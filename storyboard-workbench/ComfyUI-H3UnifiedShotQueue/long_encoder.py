import json
import math
from pathlib import Path

import folder_paths
import numpy as np
import torch
from PIL import Image
import nodes
from comfy_extras.nodes_audio import LoadAudio
from comfy_extras import nodes_minimax_h3 as native

from .manifest import input_file
from .media import run
from .planning import media

DEFAULT = json.dumps([{"name":"长对话示例","duration_seconds":15,"images":[],"audios":[],
    "prompt":"同一个连续镜头，人物自然开口说第一句，镜头缓慢靠近。",
    "continuation_prompt":"从上一段的说话动作继续，人物说完后自然停顿，保持镜头运动。"}],ensure_ascii=False)

class LongEncoder:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required":{
            "clip":("CLIP",),"vae":("VAE",),"audio_vae":("VAE",),
            "width":("INT",{"default":1152,"min":32,"max":4096,"step":32}),
            "height":("INT",{"default":640,"min":32,"max":4096,"step":32}),
            "shots_json":("STRING",{"default":DEFAULT,"multiline":True}),
            "window_seconds":("FLOAT",{"default":6,"min":3,"max":10,"step":0.25}),
            "overlap_frames":(["5","22","39"],{"default":"22"}),
            "generated_audio":("BOOLEAN",{"default":True}),
            "offload_between":("BOOLEAN",{"default":True}),
            "segment_payload":("STRING",{"default":""}),
        }}

    RETURN_TYPES = ("CONDITIONING","LATENT")
    RETURN_NAMES = ("positive","LATENT")
    FUNCTION = "encode"
    CATEGORY = "conditioning/minimax"

    def encode(self, clip, vae, audio_vae, width, height, shots_json, window_seconds,
               overlap_frames, generated_audio, offload_between, segment_payload):
        if not segment_payload:
            raise ValueError("请使用「运行长镜队列」，普通运行不会提交完整分段")
        if offload_between:
            # Native ComfyUI worker consumes this after completing SaveVideo and
            # before dequeuing the next job. This clears both executor and model caches.
            from server import PromptServer
            PromptServer.instance.prompt_queue.set_flag("free_memory", True)
        data = json.loads(segment_payload)
        part, shot = data["part"],data["shot"]
        root = Path(folder_paths.get_input_directory()).resolve()
        tail = data["tail"]
        if len(tail) != part["overlap"] or len(tail) not in (0,5,22,39):
            raise ValueError("续段必须使用完整的上一段连续尾帧")
        guide = None
        if tail:
            def read(name):
                with Image.open(input_file(name,root)) as im:
                    if im.size != (width,height):
                        raise ValueError("接续帧尺寸与当前镜头不一致")
                    return np.array(im.convert("RGB"))
            guide = torch.from_numpy(np.stack([read(name) for name in tail])).float().div_(255)
        # Original timeline-director semantics: the continuation is a native
        # guide, never a numbered Picture reference. Keep the user's original
        # enabled picture references in the same order on every segment.
        images = {}
        for i,name in enumerate(media(shot,"images")):
            input_file(name,root)
            images[f"ref_image_{i}"] = nodes.LoadImage().load_image(name)[0]
        audios = {}
        for i,name in enumerate(media(shot,"audios")):
            input_file(name,root)
            audios[f"ref_audio_{i}"] = LoadAudio.execute(name)[0]
        videos = {}
        if part["ref"]:
            count = part["ref"]
            legal = 5+17*math.ceil((count-5)/17)
            if legal > part["raw"]:
                raise ValueError("参考窗口超出采样段")
            w,h = width,height
            source = input_file(media(shot,"videos")[0],root)
            vf = (f"fps=24,scale={w}:{h}:force_original_aspect_ratio=decrease,"
                  f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1")
            raw = run(["-ss",f"{part['start']/24:.9f}","-i",source,"-an","-vf",vf,
                       "-frames:v",count,"-f","rawvideo","-pix_fmt","rgb24","pipe:1"], capture=True)
            count_actual, remainder = divmod(len(raw),w*h*3)
            if remainder or not count_actual or count_actual < count-1:
                raise ValueError("参考视频窗口缺帧；请先转存为 24 fps 的 MP4")
            pixels = np.frombuffer(raw,dtype=np.uint8).reshape(count_actual,h,w,3)
            if legal != count_actual:
                pixels = np.pad(pixels,((0,legal-count_actual),(0,0),(0,0),(0,0)),mode="edge")
            videos["ref_video_0"] = torch.from_numpy(pixels.copy()).float().div_(255)
        result = native.MiniMaxH3ReferenceToVideo.execute(clip=clip,vae=vae,audio_vae=audio_vae,
            width=width,height=height,length=part["raw"],ref_image_size="match",prompt=part["prompt"],
            ref_images=images,ref_audios=audios,ref_videos=videos)
        positive,latent = result[0],result[1]
        del result,images,audios,videos
        soundtrack = None
        if shot.get("final_audio"):
            # Same absolute audio timeline as the final mux; overlap stays aligned.
            audio_path = input_file(shot["final_audio"],root)
            start = part["start"]*2000
            end = (part["start"]+part["raw"])*2000
            # Seek close to the needed interval before resampling; do not decode
            # the whole dialogue track for every continuation.
            pcm = run(["-ss",f"{start/48000:.9f}","-i",audio_path,"-vn","-af",
                       f"aresample=48000,apad,atrim=end_sample={end-start}",
                       "-ar",48000,"-ac",2,"-f","f32le","pipe:1"],capture=True)
            if pcm:
                signal = np.frombuffer(pcm,dtype="<f4").reshape(-1,2).T.copy()
                soundtrack = {"waveform":torch.from_numpy(signal).unsqueeze(0),"sample_rate":48000}
        if soundtrack is None and data.get("tail_audio"):
            if guide is None:
                raise ValueError("声音续接必须与上一段画面尾帧同时提供")
            previous_audio = input_file(data["tail_audio"], root)
            soundtrack = LoadAudio.execute(data["tail_audio"])[0]
            expected = part["overlap"] * 2000
            waveform = soundtrack["waveform"]
            if soundtrack["sample_rate"] != 48000 or waveform.shape[-1] != expected:
                raise ValueError("声音续接长度与画面重叠帧不一致")
        if guide is not None or soundtrack is not None:
            positive = native.MiniMaxH3AddGuide.execute(positive,latent,0,vae=vae,image=guide,audio_vae=audio_vae,audio=soundtrack)[0]
        for frame_guide in part.get("frame_guides", []):
            name = frame_guide["image"]
            input_file(name, root)
            still = nodes.LoadImage().load_image(name)[0]
            positive = native.MiniMaxH3AddGuide.execute(
                positive, latent, frame_guide["frame"], vae=vae, image=still,
                audio_vae=audio_vae, audio=None)[0]
        return positive,latent
