"""Best-effort diagnostics for existing workflows; never gates a render."""
import contextvars
import datetime
import json
import logging
from pathlib import Path
import queue
import threading
import shutil
import subprocess
import uuid
from contextlib import contextmanager

import folder_paths

SCOPE = contextvars.ContextVar("h3_unified_diagnostics", default=None)
TYPE = "H3UnifiedShotQueueReferenceToVideo"
TRACE = "H3UnifiedVRAMTrace"
SAMPLERS = {"SelfLiftH3Sampler", "KSampler", "KSamplerAdvanced"}
log = logging.getLogger(__name__)
WRITERS = {}


def directory(run_id):
    return Path(folder_paths.get_output_directory()) / "h3unifiedshotqueue_diagnostics" / str(uuid.UUID(run_id))


def instrument(prompt, node_id, outer, index, part=None):
    if not outer.get("diagnostics"):
        return
    try:
        inputs = prompt[node_id]["inputs"]
        shots = json.loads(inputs["shots_json"])
        candidates = []
        for sid, n in list(prompt.items()):
            socket = n.get("inputs", {}).get("model")
            if n.get("class_type") in SAMPLERS and isinstance(socket, list) and len(socket) == 2 and str(socket[0]) in prompt:
                candidates.append((sid, n, socket))
        shots[0]["_diag"] = {"run":outer["id"], "shot":index+1, "part":part,
                              "samplers":len(candidates)}
        encoded = json.dumps(shots, ensure_ascii=False)
        additions = {}
        changes = []
        cursor = max((int(k) for k in prompt if k.isdecimal()),default=0)+1
        for sid, node, socket in candidates:
            if prompt[str(socket[0])].get("class_type") == TRACE:
                continue
            trace_id = str(cursor)
            cursor += 1
            additions[trace_id] = {"class_type":TRACE,"inputs":{"model":socket[:]}}
            changes.append((node,trace_id))
        inputs["shots_json"] = encoded
        prompt.update(additions)
        for node, trace_id in changes:
            node["inputs"]["model"] = [trace_id,0]
    except Exception:
        log.warning("[H3 diagnostics] graph instrumentation skipped", exc_info=True)


def record(event, **fields):
    state = SCOPE.get()
    if state is None:
        return
    try:
        item = {"time":datetime.datetime.now().astimezone().isoformat(timespec="milliseconds"),
                **state, "event":event, **fields}
        writer = WRITERS.get(state["run"])
        if writer is not None:
            writer[0].put_nowait(item)
    except Exception:
        # Observability must not stop the queue, e.g. if the drive is full.
        pass


@contextmanager
def scope(prompt,prompt_id):
    state = None
    try:
        for n in prompt.values():
            if n.get("class_type") != TYPE:
                continue
            data = json.loads(n["inputs"]["shots_json"])[0].get("_diag")
            if isinstance(data,dict):
                run = str(uuid.UUID(data["run"]))
                if run in WRITERS:
                    state = {"run":run,"shot":data.get("shot"),"part":data.get("part"),
                             "samplers":data.get("samplers"),"prompt_id":str(prompt_id)}
            break
    except Exception:
        pass
    token = SCOPE.set(state)
    record("execution.begin")
    try:
        yield
    finally:
        record("execution.end")
        SCOPE.reset(token)


def write_events(dest, inbox, finished):
    try:
        with (dest/"sampling.jsonl").open("a",encoding="utf-8",buffering=1) as f:
            while not finished.is_set() or not inbox.empty():
                try:
                    item=inbox.get(timeout=0.25)
                except queue.Empty:
                    continue
                try:
                    f.write(json.dumps(item,ensure_ascii=False)+"\n")
                except (TypeError,ValueError):
                    continue
    except Exception:
        log.warning("[H3 diagnostics] sampling log unavailable",exc_info=True)


def start(run):
    try:
        dest = directory(run["id"])
        dest.mkdir(parents=True,exist_ok=True)
        inbox,finished=queue.Queue(maxsize=8192),threading.Event()
        writer=threading.Thread(target=write_events,args=(dest,inbox,finished),daemon=True)
        WRITERS[run["id"]]=(inbox,finished,writer)
        writer.start()
        run["diagnostics"] = f"h3unifiedshotqueue_diagnostics/{run['id']}"
        binary = shutil.which("nvidia-smi")
        if not binary:
            return None
        with (dest/"gpu.csv").open("wb") as out:
            return subprocess.Popen([binary,
                "--query-gpu=timestamp,index,memory.used,memory.total,utilization.gpu,power.draw",
                "--format=csv,nounits","--loop=3"],stdout=out,stderr=subprocess.DEVNULL,
                creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
    except Exception:
        log.warning("[H3 diagnostics] GPU recorder unavailable",exc_info=True)
        return None


def stop(proc, run_id):
    writer = WRITERS.pop(run_id,None)
    if writer is not None:
        writer[1].set()
        writer[2].join(timeout=2)
    if proc is None:
        return
    try:
        if proc.poll() is None:
            proc.terminate()
        proc.wait(timeout=2)
    except Exception:
        log.warning("[H3 diagnostics] GPU recorder did not exit cleanly",exc_info=True)
