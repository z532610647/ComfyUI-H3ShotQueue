"""Use ComfyUI's estimated-memory patcher for this diffusion model only."""
import logging

import comfy.sd
import folder_paths
import nodes as core_nodes
import torch


class H3UnifiedEstimateUNETLoader:
    @classmethod
    def INPUT_TYPES(cls):
        return core_nodes.UNETLoader.INPUT_TYPES()

    RETURN_TYPES = ("MODEL",)
    FUNCTION = "load_unet"
    CATEGORY = "model/loaders"

    def load_unet(self, unet_name, weight_dtype):
        # Match the installed core UNETLoader options; only loading policy changes.
        options = {}
        if weight_dtype in ("fp8_e4m3fn", "fp8_e4m3fn_fast"):
            options["dtype"] = torch.float8_e4m3fn
            if weight_dtype == "fp8_e4m3fn_fast":
                options["fp8_optimizations"] = True
        elif weight_dtype == "fp8_e5m2":
            options["dtype"] = torch.float8_e5m2
        elif weight_dtype != "default":
            raise ValueError(f"不支持的模型精度：{weight_dtype}")
        path = folder_paths.get_full_path_or_raise("diffusion_models", unet_name)
        model = comfy.sd.load_diffusion_model(path, model_options=options, disable_dynamic=True)
        if model.is_dynamic():
            raise RuntimeError("主模型未切换到估算式加载，请检查 ComfyUI 版本")
        logging.info("[H3UnifiedShotQueue] diffusion model: estimate-based loading (DynamicVRAM disabled for this model only): %s", unet_name)
        return (model,)
