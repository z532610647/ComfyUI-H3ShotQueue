"""One complete ComfyUI prompt per shot; verified-save + cleanup barrier.

The executor wrapper only acts on tokens registered by this controller. The
native prompt route performs validation/queue insertion, so queue tuple formats
are not duplicated here. No sampler, decoder, CreateVideo or SaveVideo is patched.
"""
import asyncio
import copy
import gc
import json
import logging
import os
import re
import tempfile
import threading
import time
import uuid
from pathlib import Path

from aiohttp import web
import av
import execution
import folder_paths
import comfy.model_management as mm
from server import PromptServer

from .manifest import input_file, parse_shots, save_nodes, image_enabled, numbered_prefix

from .import_bundle import import_project
from . import long_runner, diagnostics
from .reference_nodes import reference_config, apply_reference

TYPE = "H3UnifiedShotQueueReferenceToVideo"
RUNS = {}
TICKETS = {}
LOCK = threading.RLock()
ACTIVE = None


def record_resolution(run_token, width, height, mode):
    """Record resolved native-node dimensions after upstream INT links execute."""
    with LOCK:
        ticket = TICKETS.get(run_token)
        if ticket is not None:
            ticket["resolution"] = {"width": width, "height": height, "mode": mode,
                                    "megapixels": width * height / (1024 * 1024)}


def list_assets(root):
    root = root.resolve()
    result = {"images": [], "audios": [], "videos": []}
    excluded = {"clipspace", "pasted", "temp", "tmp", "cache", "caches", "__pycache__", "thumbnails"}
    for directory, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d.casefold() not in excluded and not d.startswith('.')
                   and not (Path(directory) / d).is_symlink()]
        for name in files:
            p = Path(directory) / name
            if name.startswith('.') or name.casefold().startswith(('clipspace-', 'comfy_temp_')):
                continue
            if not p.resolve().is_relative_to(root):
                continue
            ext = p.suffix.lower()
            key = 'images' if ext in {'.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff'} else (
                'audios' if ext in {'.wav', '.mp3', '.flac', '.ogg', '.m4a', '.aac', '.opus'} else (
                'videos' if ext in {'.mp4','.mov','.mkv','.webm','.avi','.m4v'} else None))
            if key:
                result[key].append(p.relative_to(root).as_posix())
    return {k: sorted(v) for k, v in result.items()}


def verify_mp4(outputs, ids, prefix):
    root = Path(folder_paths.get_output_directory()).resolve()
    expected = (root / prefix).resolve()
    saved = []
    for node_id in ids:
        ui = outputs.get(node_id, {})
        entries = ui.get("images", []) + ui.get("videos", [])
        found = []
        for entry in entries:
            if not isinstance(entry, dict) or entry.get("type") != "output":
                continue
            path = (root / entry.get("subfolder", "") / entry.get("filename", "")).resolve()
            if not path.is_relative_to(root):
                raise ValueError("SaveVideo 输出超出 output 目录")
            if path.suffix.lower() != ".mp4":
                raise ValueError("SaveVideo 未生成 MP4；队列停止，编码配置未自动更改")
            if path.parent != expected.parent or not path.name.startswith(expected.name + "_"):
                raise ValueError("SaveVideo 返回了与当前镜头前缀不符的文件")
            if not path.is_file() or path.stat().st_size == 0:
                raise ValueError(f"MP4 不存在或为空: {path}")
            before = (path.stat().st_size, path.stat().st_mtime_ns)
            # Decode all video/audio packets to EOF, detecting truncated output.
            counts = {}
            with av.open(str(path)) as container:
                streams = [s for s in container.streams if s.type in ("video", "audio")]
                if not any(s.type == "video" for s in streams):
                    raise ValueError("MP4 中没有视频流")
                for stream in streams:
                    counts[stream.index] = 0
                for packet in container.demux(streams):
                    for frame in packet.decode():
                        counts[packet.stream.index] += 1
                if not counts or not all(counts.values()):
                    raise ValueError("MP4 包含无法解码的空视频/音频流")
            if before != (path.stat().st_size, path.stat().st_mtime_ns):
                raise ValueError("MP4 验证期间仍在变化")
            found.append(path.relative_to(root).as_posix())
        if not found:
            raise ValueError(f"SaveVideo {node_id} 没有返回已保存的视频")
        saved.extend(found)
    return saved


def cleanup_save_alias(source, target, attempt=0):
    # The native preview/indexer may still hold the old path open on Windows.
    # Remove only the alias of this exact completed video, never a replaced file.
    try:
        if not source.exists() or not target.exists() or not os.path.samefile(source, target):
            return
        source.unlink()
    except PermissionError:
        if attempt < 12:
            timer = threading.Timer(5, cleanup_save_alias, args=(source, target, attempt + 1))
            timer.daemon = True
            timer.start()
        else:
            logging.warning('[H3ShotQueue] 视频已保存；旧文件名仍被占用，保留兼容路径: %s', source)
    except OSError:
        logging.warning('[H3ShotQueue] 视频已保存；旧路径暂无法清理: %s', source, exc_info=True)


def finalize_filename(outputs, ids, files, prefix):
    # Only the versioned H3 naming convention is finalized; legacy prefixes stay valid.
    if not re.fullmatch(r'minimax[0-9]{12}-[0-9]+-[0-9]+', prefix):
        return files
    root = Path(folder_paths.get_output_directory()).resolve()
    unique = list(dict.fromkeys(files))
    if len(unique) != 1:
        raise ValueError('精确命名要求每镜头保存一个 MP4；原文件已保留')
    source = (root / unique[0]).resolve()
    target = (root / (prefix + '.mp4')).resolve()
    if not source.is_relative_to(root) or not target.is_relative_to(root):
        raise ValueError('视频路径超出 output 目录')
    if source != target:
        # Exclusive creation: never overwrite a prior result, even during a race.
        try:
            os.link(source, target)
        except FileExistsError as exc:
            if not os.path.samefile(source, target):
                raise ValueError('同名视频已存在，原保存文件保留：' + target.name) from exc
        cleanup_save_alias(source, target)
    for node_id in ids:
        ui = outputs.get(node_id, {})
        for entry in ui.get('images', []) + ui.get('videos', []):
            if isinstance(entry, dict) and entry.get('type') == 'output':
                original = (root / entry.get('subfolder', '') / entry.get('filename', '')).resolve()
                if original == source:
                    entry['filename'] = target.name
                    entry['subfolder'] = target.parent.relative_to(root).as_posix()
                    if entry['subfolder'] == '.':
                        entry['subfolder'] = ''
    return [target.relative_to(root).as_posix()]


def install_barrier():
    original = execution.PromptExecutor.execute
    if getattr(original, "_h3unifiedshotqueue", False):
        return

    def wrapped(executor, prompt, prompt_id, *args, **kwargs):
        with diagnostics.scope(prompt,prompt_id):
            return execute_scoped(executor,prompt,prompt_id,*args,**kwargs)

    def execute_scoped(executor, prompt, prompt_id, *args, **kwargs):
        with LOCK:
            ticket = next((TICKETS.get(n.get("inputs", {}).get("run_token"))
                           for n in prompt.values() if n.get("class_type") == TYPE
                           and n.get("inputs", {}).get("run_token") in TICKETS), None)
        if ticket is None:
            return original(executor, prompt, prompt_id, *args, **kwargs)
        ticket["phase"] = "generating"
        try:
            result = original(executor, prompt, prompt_id, *args, **kwargs)
            if not executor.success:
                raise RuntimeError("ComfyUI 生成失败或被中断，请查看原执行错误")
            ticket["phase"] = "verifying_mp4"
            ticket["files"] = verify_mp4(executor.history_result.get("outputs", {}),
                                          ticket["save_ids"], ticket["prefix"])
            ticket["files"] = finalize_filename(executor.history_result.get("outputs", {}),
                                                 ticket["save_ids"], ticket["files"], ticket["prefix"])
            ticket["verified"] = True
            # Native SaveVideo already emitted its original counter filename.
            # Publish the final UI record as well; task_done will persist the same record.
            try:
                server = PromptServer.instance
                for save_id in ticket["save_ids"]:
                    ui = executor.history_result.get("outputs", {}).get(save_id)
                    if ui is not None:
                        server.send_sync("executed", {"node": save_id, "display_node": save_id,
                                                       "output": ui, "prompt_id": prompt_id},
                                         getattr(server, "client_id", None))
            except Exception:
                logging.warning('[H3ShotQueue] 结果事件更新失败，结果仍保存在任务历史', exc_info=True)
            return result
        except Exception as exc:
            ticket["error"] = f"{type(exc).__name__}: {exc}"
            executor.success = False
            executor.add_message("execution_error", {
                "prompt_id": prompt_id, "node_id": None, "node_type": TYPE,
                "executed": [], "exception_message": ticket["error"],
                "exception_type": type(exc).__name__, "traceback": [],
                "current_inputs": {}, "current_outputs": [],
            }, broadcast=False)
            # Barrier failures also make native history fail.
            return None
        finally:
            ticket["phase"] = "cleaning"
            try:
                # reset() also resets status; preserve it for task_done history.
                success, messages = executor.success, executor.status_messages
                history = getattr(executor, "history_result", {"outputs": {}})
                try:
                    executor.reset()
                finally:
                    executor.success, executor.status_messages = success, messages
                    executor.history_result = history
                mm.unload_all_models()
                gc.collect()
                mm.soft_empty_cache()
                ticket["cleaned"] = True
            except Exception as exc:
                ticket["error"] = f"缓存清理失败: {exc}"
                executor.success = False
                executor.add_message("execution_error", {
                    "prompt_id": prompt_id, "node_id": None, "node_type": TYPE,
                    "executed": [], "exception_message": ticket["error"],
                    "exception_type": type(exc).__name__, "traceback": [],
                    "current_inputs": {}, "current_outputs": [],
                }, broadcast=False)
            ticket["phase"] = "barrier_done"
            ticket["done"] = True

    wrapped._h3unifiedshotqueue = True
    execution.PromptExecutor.execute = wrapped


async def native_submit(payload):
    # Use the actual /prompt handler, including its current schema validation,
    # prompt hooks, partial execution checks and queue insertion implementation.
    class Request:
        headers = {}

        async def json(self):
            return payload

    server = PromptServer.instance
    for route in server.routes:
        if getattr(route, "method", None) == "POST" and getattr(route, "path", None) == "/prompt":
            response = await route.handler(Request())
            data = json.loads(response.body)
            if response.status != 200 or data.get("node_errors"):
                # A successful prompt can report irrelevant node errors; the
                # caller preflights the same payload before reaching here.
                if response.status != 200:
                    raise ValueError(json.dumps(data, ensure_ascii=False))
            return data["prompt_id"]
    raise RuntimeError("找不到 ComfyUI 原生 /prompt 路由，无法安全提交队列")


async def drive(run, template, node_id, shots, extra_data, client_id):
    global ACTIVE
    token = None
    gpu_recorder = diagnostics.start(run)
    try:
        for index in range(run["start"], run.get("end", len(shots))):
            if run["cancel"]:
                break
            run["index"] = index
            run["shot_name"] = shots[index].get("name") or f"镜头 {index + 1}"
            label = f"H3 镜头 {index + 1}/{len(shots)} · {run['shot_name']}"
            logging.info("[H3ShotQueue] %s: 提交完整工作流", label)
            shot = shots[index]
            routed = shot.get("_queue_route")
            if routed is not None:
                state = {"id":f"{run['id']}-{index+1:03d}","status":"running","results":[]}
                save_id, subgraph = long_runner.select_graph(template,node_id)
                run["phase"] = "running"
                await long_runner.drive(state,subgraph,node_id,save_id,[(shot,routed)],client_id,run,extra_data)
                if state["status"] == "error":
                    raise RuntimeError(state["error"])
                if state["results"]:
                    run["completed"].append({"index":index,"prompt_id":state.get("prompt_id"),
                        "files":state["results"],"name":run["shot_name"],"mode":routed["mode"]})
                    save_result(run)
                if run["cancel"]:
                    break
                continue
            prompt = copy.deepcopy(template)
            prompt[node_id].setdefault("_meta", {})["title"] = label
            token = str(uuid.uuid4())
            # Only the selected shot is submitted. Other assets never enter the
            # executor, its tensor cache or the sampler as a cross-shot batch.
            inputs = prompt[node_id]["inputs"]
            current_shot = copy.deepcopy(shots[index])
            current_shot.update(filename_prefix=numbered_prefix(current_shot, index), _filename_run_token=token)
            inputs.update(shots_json=json.dumps([current_shot], ensure_ascii=False),
                          shot_index=0, run_token=token)
            ticket = {"done": False, "verified": False, "cleaned": False,
                      "phase": "queued", "save_ids": save_nodes(prompt, node_id),
                      "prefix": current_shot["filename_prefix"]}
            with LOCK:
                TICKETS[token] = ticket
            run["ticket"] = ticket
            run["phase"] = "running"
            shot_extra = copy.deepcopy(extra_data)
            shot_extra["h3shotqueue"] = {"shot_number": index + 1, "shot_name": run["shot_name"]}
            for n in shot_extra.get("extra_pnginfo", {}).get("workflow", {}).get("nodes", []):
                if str(n.get("id")) == node_id:
                    n["title"] = label
            diagnostics.instrument(prompt,node_id,run,index)
            prompt_id = await native_submit({"prompt": prompt, "extra_data": shot_extra,
                                             "client_id": client_id})
            run["prompt_id"] = prompt_id
            run.setdefault("first_prompt_id", prompt_id)
            # History is populated AFTER executor.execute returns and task_done
            # runs. Both conditions are required, including completed status.
            missing_since = None
            while True:
                history = PromptServer.instance.prompt_queue.get_history(prompt_id)
                if prompt_id in history:
                    item = history[prompt_id]
                    break
                running, pending = PromptServer.instance.prompt_queue.get_current_queue()
                present = any(str(x[1]) == prompt_id for x in running + pending)
                if present:
                    missing_since = None
                elif missing_since is None:
                    missing_since = time.monotonic()
                elif time.monotonic() - missing_since > 5:
                    raise RuntimeError("当前任务已被移出队列，且没有完成历史；已停止后续镜头")
                await asyncio.sleep(0.5)
            if not ticket["done"] or not ticket["verified"] or not ticket["cleaned"] or ticket.get("error"):
                raise RuntimeError(ticket.get("error", "MP4 验证/缓存清理屏障未完成"))
            status = item.get("status", {})
            if not status.get("completed") or status.get("status_str") != "success":
                raise RuntimeError("ComfyUI 未报告整条工作流成功完成")
            run["completed"].append({"index": index, "prompt_id": prompt_id, "files": ticket["files"], "name": current_shot.get("name", label),
                                     **({"resolution": ticket["resolution"]} if "resolution" in ticket else {})})
            save_result(run)
            logging.info("[H3ShotQueue] %s: MP4 已验证、缓存已清理、任务历史成功", label)
            with LOCK:
                TICKETS.pop(token, None)
            token = None
        run["phase"] = "cancelled" if run["cancel"] else "complete"
    except Exception as exc:
        run["phase"] = "failed"
        run["error"] = str(exc)
        logging.exception("[H3ShotQueue] 队列停止")
    finally:
        await asyncio.to_thread(diagnostics.stop,gpu_recorder,run['id'])
        with LOCK:
            if token:
                TICKETS.pop(token, None)
            ACTIVE = None
        run["finished_at"] = time.time()
        save_result(run)


def result_path(run_id):
    identity = str(uuid.UUID(str(run_id)))
    return Path(folder_paths.get_output_directory()) / 'h3unifiedshotqueue_results' / (identity + '.json')


def save_result(run):
    try:
        path = result_path(run['id'])
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_suffix('.tmp')
        temporary.write_text(json.dumps({k:v for k,v in run.items() if k != 'task'}, ensure_ascii=False), encoding='utf-8')
        os.replace(temporary, path)
    except Exception:
        logging.exception('[H3ShotQueue] 无法保存结果索引')


def register_routes():
    routes = PromptServer.instance.routes

    @routes.get("/h3unifiedshotqueue/assets")
    async def assets(request):
        root = Path(folder_paths.get_input_directory()).resolve()
        return web.json_response(await asyncio.to_thread(list_assets, root))

    @routes.post("/h3unifiedshotqueue/import")
    async def import_file(request):
        try:
            reader = await request.multipart()
            field = await reader.next()
            if field is None or not field.filename:
                raise ValueError('请选择 JSON 或 ZIP 文件')
            with tempfile.TemporaryFile() as stream:
                size = 0
                while True:
                    chunk = await field.read_chunk()
                    if not chunk:
                        break
                    size += len(chunk)
                    if size > 2 * 1024**3:
                        raise ValueError('上传文件不能超过 2GB')
                    stream.write(chunk)
                stream.seek(0)
                result = await asyncio.to_thread(import_project, stream, field.filename, folder_paths.get_input_directory())
            return web.json_response(result)
        except Exception as exc:
            return web.json_response({'error': str(exc)}, status=400)

    @routes.post("/h3unifiedshotqueue/start")
    async def start(request):
        global ACTIVE
        if ACTIVE is not None:
            return web.json_response({"error": "已有分镜队列运行中"}, status=409)
        # Reserve before the first await to prevent two concurrent starts.
        ACTIVE = "validating"
        try:
            body = await request.json()
            prompt = body["prompt"]
            node_id = str(body["node_id"])
            h3s = [k for k, n in prompt.items() if n.get("class_type") == TYPE]
            if h3s != [node_id]:
                raise ValueError("一次队列运行必须恰好有一个 H3 分镜队列节点")
            shots = parse_shots(prompt[node_id]["inputs"]["shots_json"])
            # Editing selection is independent from execution. Full queue is
            # always the default; continuation requires an explicit API field.
            start_index = int(body.get("start_index", 0))
            if not 0 <= start_index < len(shots):
                raise ValueError("当前镜头索引超出范围")
            mode = body.get("mode", "remaining")
            if mode not in {"remaining", "single"}:
                raise ValueError("不支持的运行模式")
            end_index = start_index + 1 if mode == "single" else len(shots)
            root = Path(folder_paths.get_input_directory())
            for shot in shots[start_index:end_index]:
                enabled_images = [name for i, name in enumerate(shot.get("images", [])) if image_enabled(shot, i)]
                for name in enabled_images + shot.get("audios", []):
                    if name:
                        input_file(name, root)
            video,reference_seconds = reference_config(prompt,node_id)
            for shot in shots[start_index:end_index]:
                apply_reference(shot,video,reference_seconds)
                if shot.get("require_reference_video") and not (shot.get("reference_video") or any(shot.get("videos") or [])):
                    raise ValueError("请先在「H3 参考视频」选文件，再开始动作迁移")
                for key in ("_queue_route","_segment_payload","_segment_prefix","_diag"):
                    shot.pop(key,None)
                generation_mode = shot.get("generation_mode","auto")
                has_media = bool(shot.get("videos") or shot.get("reference_video") or shot.get("final_audio"))
                if generation_mode != "auto" or has_media or (shot.get("duration_seconds") or 0)>10:
                    _, job = (await asyncio.to_thread(long_runner.make_plan,[shot],shot.get("window_seconds",6),5))[0]
                    shot["_queue_route"] = job
            ids = save_nodes(prompt, node_id)
            if any("_queue_route" in shot for shot in shots[start_index:end_index]):
                long_runner.select_graph(prompt,node_id)
            check = await execution.validate_prompt(str(uuid.uuid4()), prompt, None)
            if not check[0] or not set(ids).issubset(check[2]):
                raise ValueError("工作流验证失败或 SaveVideo 不可执行: " + str(check[1:]))
            run_id = str(uuid.uuid4())
            run = {"id": run_id, "phase": "starting", "start": start_index,
                   "end": end_index, "mode": mode, "planned": end_index - start_index,
                   "node_id": node_id,
                   "index": start_index, "total": len(shots), "cancel": False,
                   "completed": [], "created_at": time.time()}
            # Keep a bounded, tensor-free status history.
            if len(RUNS) >= 20:
                RUNS.pop(next(iter(RUNS)))
            RUNS[run_id] = run
            ACTIVE = run_id
            run["task"] = asyncio.create_task(drive(run, prompt, node_id, shots,
                                                     body.get("extra_data", {}), body.get("client_id")))
            while "prompt_id" not in run and run["phase"] in {"starting", "running"}:
                await asyncio.sleep(0.05)
            if "prompt_id" not in run:
                return web.json_response({"error": run.get("error", "首镜头未能提交")}, status=400)
            return web.json_response({"run_id": run_id, "prompt_id": run.get("first_prompt_id", run["prompt_id"]),
                                      "number": 0, "node_errors": {}})
        except Exception as exc:
            ACTIVE = None
            return web.json_response({"error": str(exc)}, status=400)

    @routes.get("/h3unifiedshotqueue/status")
    async def status(request):
        run_id = request.query.get("run_id") or ACTIVE or next(reversed(RUNS), None)
        run = RUNS.get(run_id)
        if run is None and run_id:
            try:
                run = json.loads(result_path(run_id).read_text(encoding='utf-8'))
                if run.get('phase') not in {'complete', 'failed', 'cancelled'}:
                    run['phase'] = 'interrupted'
            except (ValueError, OSError):
                pass
        return web.json_response({k: v for k, v in run.items() if k != "task"} if run else {"phase": "idle"})

    @routes.post("/h3unifiedshotqueue/cancel")
    async def cancel(request):
        body = await request.json()
        run = RUNS.get(body.get("run_id") or ACTIVE)
        if run:
            run["cancel"] = True
        return web.json_response({"ok": True})


install_barrier()
register_routes()
