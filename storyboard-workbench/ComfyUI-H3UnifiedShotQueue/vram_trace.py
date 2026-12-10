"""Opt-in per-model sampler tracing. Never moves, frees or synchronizes tensors."""
import contextvars
import itertools
import logging
import time

import comfy.patcher_extension as extension
import torch

from .diagnostics import record

logger = logging.getLogger(__name__)
sequence = itertools.count(1)
current = contextvars.ContextVar("h3_vram_trace", default=None)
MIB = 1024**2


def emit(state, event, **fields):
    data = {"pass": state["id"], "event": event, **fields}
    try:
        device = state["device"]
        if getattr(device, "type", None) == "cuda":
            data.update(torch_alloc_mib=round(torch.cuda.memory_allocated(device)/MIB,1),
                        torch_reserved_mib=round(torch.cuda.memory_reserved(device)/MIB,1))
    except Exception:
        pass
    record("sampler."+event, pass_id=state["id"], **{k:v for k,v in data.items() if k not in ("event","pass")})
    logger.info("[H3 VRAM trace] %s", " ".join(f"{k}={v}" for k,v in data.items()))


def trace_predict(executor, *args, **kwargs):
    state = current.get()
    if state is None:
        return executor(*args, **kwargs)
    state["predict"] += 1
    index = state["predict"]
    emit(state, "predict.begin", call=index)
    start = time.perf_counter()
    try:
        return executor(*args, **kwargs)
    finally:
        emit(state, "predict.end", call=index, seconds=round(time.perf_counter()-start,3))


def trace_outer(executor, *args, **kwargs):
    patcher = getattr(executor.class_obj, "model_patcher", None)
    state = {"id":next(sequence), "predict":0, "device":getattr(patcher,"load_device",None)}
    token = current.set(state)
    start = time.perf_counter()
    try:
        args = list(args)
        callback = args[5] if len(args)>5 else kwargs.get("callback")
        if callable(callback):
            def wrapped_callback(step, *values, **options):
                emit(state, "callback.begin", step=step+1)
                began = time.perf_counter()
                try:
                    return callback(step, *values, **options)
                finally:
                    emit(state, "callback.end", step=step+1, seconds=round(time.perf_counter()-began,3))
            if len(args)>5:
                args[5]=wrapped_callback
            else:
                kwargs["callback"]=wrapped_callback
        sigmas = args[3] if len(args)>3 else kwargs.get("sigmas")
        emit(state,"sample.begin",sigmas=getattr(sigmas,"shape",("? ",))[-1],
             patcher=type(patcher).__name__, latent_shapes=kwargs.get("latent_shapes"))
        return executor(*args, **kwargs)
    finally:
        current.reset(token)
        emit(state,"sample.end",seconds=round(time.perf_counter()-start,3))


class H3UnifiedVRAMTrace:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required":{"model":("MODEL",)}}

    RETURN_TYPES = ("MODEL",)
    FUNCTION = "attach"
    CATEGORY = "model/debug"

    def attach(self, model):
        traced = model.clone()
        traced.add_wrapper_with_key(extension.WrappersMP.OUTER_SAMPLE,"h3_vram_trace",trace_outer)
        traced.add_wrapper_with_key(extension.WrappersMP.PREDICT_NOISE,"h3_vram_trace",trace_predict)
        return (traced,)
