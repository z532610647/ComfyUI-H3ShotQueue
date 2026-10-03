import json
from pathlib import Path

import folder_paths
import nodes
from comfy_extras.nodes_audio import LoadAudio
from comfy_extras.nodes_minimax_h3 import MiniMaxH3ReferenceToVideo as NativeH3

from .manifest import input_file, parse_shots, shot_length, image_enabled, output_prefix


class H3ShotQueueReferenceToVideo:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "clip": ("CLIP",), "vae": ("VAE",), "audio_vae": ("VAE",),
                "width": ("INT", {"default": 1344, "min": 32, "max": nodes.MAX_RESOLUTION, "step": 32}),
                "height": ("INT", {"default": 768, "min": 32, "max": nodes.MAX_RESOLUTION, "step": 32}),
                "length": ("INT", {"default": 124, "min": 5, "max": 3600, "step": 17}),
                "ref_image_size": (["match", "max"], {"default": "match"}),
                "shots_json": ("STRING", {"multiline": True, "default": json.dumps([
                    {"name": "镜头 1", "prompt": "", "images": [], "audios": [],
                     "filename_prefix": "minimax"}], ensure_ascii=False)}),
                "shot_index": ("INT", {"default": 0, "min": 0, "max": 100000}),
                "run_token": ("STRING", {"default": ""}),
            },
            # Preserve the original workflow's optional reference-video sockets.
            "optional": {
                **{f"ref_videos.ref_video_{i}": ("IMAGE",) for i in range(3)},
                **{f"ref_video_audios.ref_video_audio_{i}": ("AUDIO",) for i in range(3)},
            },
        }

    RETURN_TYPES = ("CONDITIONING", "LATENT", "STRING", "INT")
    RETURN_NAMES = ("positive", "LATENT", "filename_prefix", "length")
    FUNCTION = "execute"
    CATEGORY = "model/conditioning/minimax"

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        # Local media may change without its filename changing.
        return float("nan")

    def execute(self, clip, vae, audio_vae, width, height, length,
                ref_image_size, shots_json, shot_index, run_token="", **kwargs):
        shots = parse_shots(shots_json)
        if not 0 <= shot_index < len(shots):
            raise ValueError("shot_index 超出镜头清单范围（从 0 开始）")
        shot = shots[shot_index]
        prefix = output_prefix(shot, run_token, shot_index)
        length = shot_length(shot, length)
        root = Path(folder_paths.get_input_directory())
        images, audios = {}, {}
        try:
            for i, name in enumerate(shot.get("images", [])):
                if name and image_enabled(shot, i):
                    input_file(name, root)
                    images[f"ref_image_{i}"] = nodes.LoadImage().load_image(name)[0]
            for i, name in enumerate(shot.get("audios", [])):
                if name:
                    input_file(name, root)
                    audios[f"ref_audio_{i}"] = LoadAudio.execute(name)[0]
            videos = {f"ref_video_{i}": kwargs[f"ref_videos.ref_video_{i}"] for i in range(3)
                      if kwargs.get(f"ref_videos.ref_video_{i}") is not None}
            video_audios = {f"ref_video_audio_{i}": kwargs[f"ref_video_audios.ref_video_audio_{i}"]
                            for i in range(3) if kwargs.get(f"ref_video_audios.ref_video_audio_{i}") is not None}
            result = NativeH3.execute(
                clip=clip, vae=vae, audio_vae=audio_vae, prompt=shot["prompt"],
                width=width, height=height, length=length, ref_image_size=ref_image_size,
                ref_images=images, ref_audios=audios,
                ref_videos=videos, ref_video_audios=video_audios,
            )
            return (result[0], result[1], prefix, length)
        finally:
            images.clear()
            audios.clear()
