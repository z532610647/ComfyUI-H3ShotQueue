"""Independent queue controller. Uses the native prompt and history interfaces."""
import asyncio
import copy
import json
import logging
import math
import tempfile
import time
import uuid
from pathlib import Path

import av
import folder_paths
from aiohttp import web
from server import PromptServer

from .import_bundle import import_project
from . import diagnostics
from .manifest import input_file, parse_shots
from .media import check_video, duration, join, trim
from .planning import media, plan

TYPE = "H3UnifiedShotQueueReferenceToVideo"
ACTIVE = None

def root():
    return Path(folder_paths.get_input_directory()).resolve()

def make_plan(shots, window, overlap):
    jobs = []
    for n, shot in enumerate(parse_shots(shots),1):
        try:
            videos = shot.get("videos", [])
            if "reference_video" in shot:
                if "videos" in shot:
                    raise ValueError("reference_video 与 videos 只能填写一项")
                videos = [shot.pop("reference_video")]
                shot["videos"] = videos
            if not isinstance(videos,list) or len(videos)>1 or any(not isinstance(v,str) for v in videos):
                raise ValueError("每镜最多一个视频参考路径")
            for key in ("images","audios","videos"):
                for name in media(shot,key):
                    input_file(name,root())
            if shot.get("final_audio"):
                with av.open(str(input_file(shot["final_audio"],root()))) as source:
                    if not source.streams.audio:
                        raise ValueError("final_audio 没有音轨")
                    stream = source.streams.audio[0]
                    if shot.get("duration_seconds") is None and not any(videos):
                        if stream.duration is None or not stream.time_base:
                            raise ValueError("无法探测配音时长，请填写 duration_seconds")
                        shot["duration_seconds"] = float(stream.duration*stream.time_base)
            source = duration(input_file(videos[0],root())) if videos and videos[0] else 0
            cap=shot.get("reference_limit_seconds",0)
            if type(cap) not in (int,float) or not math.isfinite(cap) or not 0<=cap<=149:
                raise ValueError("参考时长须为 0–149 秒")
            jobs.append((shot,plan(shot,source,float(window),int(overlap),reference_limit=cap)))
        except Exception as e:
            raise ValueError(f"镜头 {n}：{e}") from e
    return jobs

def select_graph(graph, node_id):
    if graph[node_id]["class_type"] != TYPE:
        raise ValueError("需要独立长镜队列节点")
    def lineage(start):
        seen, todo = set(), [start]
        while todo:
            key = todo.pop()
            if key in seen: continue
            seen.add(key)
            for v in graph[key].get("inputs",{}).values():
                if isinstance(v,list) and len(v)==2 and isinstance(v[0],str) and v[0] in graph:
                    todo.append(v[0])
        return seen
    saves = [(key,lineage(key)) for key,node in graph.items() if node["class_type"]=="SaveVideo"]
    saves = [(key,anc) for key,anc in saves if node_id in anc]
    if len(saves)!=1:
        raise ValueError("新节点须连接到唯一一个 SaveVideo")
    key,anc = saves[0]
    return key,{k:v for k,v in graph.items() if k in anc}

async def submit(prompt, client_id, extra_data=None):
    server = PromptServer.instance
    payload = {"prompt":prompt,"client_id":client_id,"extra_data":extra_data or {}}
    class LocalRequest:
        headers = {}
        async def json(self):
            return payload
    for route in server.routes:
        if getattr(route,"method",None) == "POST" and getattr(route,"path",None) == "/prompt":
            response = await route.handler(LocalRequest())
            result = json.loads(response.body)
            if response.status != 200:
                raise ValueError(json.dumps(result,ensure_ascii=False))
            return result["prompt_id"]
    raise RuntimeError("找不到 ComfyUI 原生 /prompt")

async def history(prompt_id):
    queue = PromptServer.instance.prompt_queue
    absent = None
    while True:
        record = queue.get_history(prompt_id).get(prompt_id)
        if record is not None:
            status = record.get("status",{})
            if not status.get("completed") or status.get("status_str") != "success":
                raise RuntimeError("分段生成失败："+str(status.get("messages",[]))[-1500:])
            return record
        running,pending = queue.get_current_queue()
        if any(str(row[1])==prompt_id for row in running+pending):
            absent = None
        elif absent is None:
            absent = time.monotonic()
        elif time.monotonic()-absent > 10:
            raise RuntimeError("分段已从队列移除，未成功保存")
        await asyncio.sleep(.5)

def result_video(record, save_id, out, prefix):
    ui = record.get("outputs",{}).get(save_id,{})
    for field in ("videos","images","gifs"):
        for item in ui.get(field,[]):
            if item.get("type") != "output":
                continue
            path = (out/item.get("subfolder","")/item.get("filename","")).resolve()
            if path.is_relative_to(out) and path.suffix.lower()==".mp4" and path.is_file():
                if path.relative_to(out).as_posix().startswith(prefix):
                    return path
    raise RuntimeError("SaveVideo 未返回当前分段的 MP4 文件")

def prepare_part(raw, folder, temp, index, row, need_tail, overlap, use_generated):
    check_video(raw,row["raw"])
    target = folder/f"part_{index:03d}.mp4"
    trim(raw,target,folder/f"audio_{index:03d}.wav" if use_generated else None,row)
    if not need_tail:
        return [], None
    from .media import run
    # Only the last N frames of the already trimmed segment become the next guide.
    run(["-i",target,"-an","-vf",f"trim=start_frame={row['keep']-overlap},setpts=PTS-STARTPTS",
         "-frames:v",overlap,"-start_number",0,temp/"tail_%03d.png"])
    paths = [temp/f"tail_{i:03d}.png" for i in range(overlap)]
    if not all(p.is_file() for p in paths):
        raise RuntimeError("续接帧导出不完整")
    # Save the exact generated soundtrack over the same retained tail frames.
    # It is a guide for the next window, not a second output track.
    tail_audio = None
    if use_generated:
        audio = folder/f"audio_{index:03d}.wav"
        guide_audio = temp/"tail_audio.wav"
        run(["-i",audio,"-vn","-af",
             f"atrim=start_sample={(row['keep']-overlap)*2000}:end_sample={row['keep']*2000},asetpts=PTS-STARTPTS",
             "-ar","48000","-ac","2","-c:a","pcm_s16le",guide_audio])
        tail_audio = guide_audio.relative_to(root()).as_posix()
    return [p.relative_to(root()).as_posix() for p in paths], tail_audio

def assess_seam(previous, current):
    """Cheap visual indicators, not an automatic judgment of cinematic continuity."""
    from PIL import Image, ImageChops, ImageStat
    def last(path):
        with av.open(str(path)) as c:
            result = None
            for frame in c.decode(video=0):
                result = frame.to_image().convert("RGB").resize((160, 90))
            if result is None: raise ValueError("前段没有可用视频帧")
            return result
    def first(path):
        with av.open(str(path)) as c:
            return next(c.decode(video=0)).to_image().convert("RGB").resize((160, 90))
    a,b = last(previous),first(current)
    ma,mb=ImageStat.Stat(a).mean,ImageStat.Stat(b).mean
    delta=[round((y-x)/255,5) for x,y in zip(ma,mb)]
    diff=round(sum(ImageStat.Stat(ImageChops.difference(a,b)).mean)/(3*255),5)
    return {"mean_rgb_change":delta,"frame_difference":diff,"possible_duplicate":diff<0.002}


async def drive(state, template, node_id, save_id, jobs, client_id, outer, extra_data=None):
    global ACTIVE
    out = Path(folder_paths.get_output_directory()).resolve()
    # Same legal five-frame continuation used by the original timeline director.
    overlap = 5
    try:
        for n,(shot,job) in enumerate(jobs,1):
            relative = f"h3unifiedshotqueue/{state['id']}/shot_{n:03d}"
            folder = out/relative
            folder.mkdir(parents=True,exist_ok=False)
            state.update(shot=n,name=shot.get("name",f"镜头 {n}"),mode=job["mode"],total_parts=len(job["parts"]))
            final_audio = input_file(shot["final_audio"],root()) if shot.get("final_audio") else None
            generated = final_audio is None
            tail, tail_audio = [], None
            with tempfile.TemporaryDirectory(prefix="h3longtake_",dir=root()) as temp_dir:
                for i,row in enumerate(job["parts"]):
                    if outer["cancel"]:
                        state["status"]="stopped"
                        return
                    prefix = f"{relative}/raw_{i:03d}"
                    prompt = copy.deepcopy(template)
                    inputs = prompt[node_id]["inputs"]
                    # File-based segments own their video inputs. An optional old
                    # tensor wire must not decode the full upstream video as well.
                    for key in list(inputs):
                        if key.startswith(("ref_videos.","ref_video_audios.")):
                            inputs.pop(key)
                    _,prompt = select_graph(prompt,node_id)
                    part_shot = {k:shot[k] for k in ("images","images_enabled","audios","videos","final_audio") if k in shot}
                    if "segment_images" in row:
                        part_shot["images"] = row["segment_images"]
                        part_shot["images_enabled"] = [True] * len(row["segment_images"])
                    packet = json.dumps(
                        {"shot":part_shot,"part":row,"tail":tail,"tail_audio":tail_audio},ensure_ascii=False)
                    current = dict(shot, _segment_payload=packet, _segment_prefix=prefix)
                    inputs.update(shots_json=json.dumps([current],ensure_ascii=False),shot_index=0,run_token="")
                    prompt[save_id]["inputs"]["filename_prefix"] = prefix
                    state.update(part=i+1,source_start_frame=row["start"],reference_frames=row["ref"])
                    diagnostics.instrument(prompt,node_id,outer,outer.get("index",n-1),i+1)
                    shot_extra = copy.deepcopy(extra_data or {})
                    shot_extra["h3shotqueue"] = {
                        "shot_number":outer.get("index",n-1)+1,"shot_name":state["name"],
                        "segment":i+1,"segments":len(job["parts"]),
                    }
                    pid = await submit(prompt,client_id,shot_extra)
                    state["prompt_id"] = pid
                    outer["prompt_id"] = pid
                    outer.setdefault("first_prompt_id",pid)
                    outer["ticket"] = {"phase":f"一镜到底 · 第 {i+1}/{len(job['parts'])} 段" if job["mode"]=="long" else "单段直出"}
                    record = await history(pid)
                    raw = result_video(record,save_id,out,prefix)
                    tail, tail_audio = await asyncio.to_thread(prepare_part,raw,folder,Path(temp_dir),i,row,
                                      i+1<len(job["parts"]),overlap,generated)
                    state["last_saved_part"] = f"{relative}/part_{i:03d}.mp4"
                    if i:
                        try:
                            seam = await asyncio.to_thread(assess_seam, folder/f"part_{i-1:03d}.mp4", folder/f"part_{i:03d}.mp4")
                            seam["boundary"] = f"{i}→{i+1}"
                            state.setdefault("seams", []).append(seam)
                            (folder/"seams.json").write_text(json.dumps(state["seams"], ensure_ascii=False, indent=2), encoding="utf-8")
                            logging.info("[H3UnifiedShotQueue] 接缝指标 %s", seam)
                        except Exception:
                            logging.exception("[H3UnifiedShotQueue] 接缝指标计算失败；请人工检查成片")
                final = await asyncio.to_thread(join,folder,len(job["parts"]),
                    sum(p["keep"] for p in job["parts"]),generated,final_audio)
            state["results"].append(final.relative_to(out).as_posix())
            (folder/"plan.json").write_text(json.dumps(job,ensure_ascii=False,indent=2),encoding="utf-8")
            if outer["cancel"]:
                state["status"]="stopped"
                return
        state["status"]="completed"
    except Exception as e:
        state.update(status="error",error=str(e))
    finally:
        ACTIVE = None
