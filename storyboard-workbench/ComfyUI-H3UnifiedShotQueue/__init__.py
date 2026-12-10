from .nodes import H3UnifiedShotQueueReferenceToVideo
from .estimate_loader import H3UnifiedEstimateUNETLoader
from .vram_trace import H3UnifiedVRAMTrace
from .reference_nodes import H3UnifiedReferenceVideo, H3UnifiedReferenceSeconds, H3UnifiedResultPreview
from . import queue_control

NODE_CLASS_MAPPINGS = {
    "H3UnifiedShotQueueReferenceToVideo": H3UnifiedShotQueueReferenceToVideo,
    "H3UnifiedEstimateUNETLoader": H3UnifiedEstimateUNETLoader,
    "H3UnifiedVRAMTrace": H3UnifiedVRAMTrace,
    "H3UnifiedReferenceVideo": H3UnifiedReferenceVideo,
    "H3UnifiedReferenceSeconds": H3UnifiedReferenceSeconds,
    "H3UnifiedResultPreview": H3UnifiedResultPreview,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "H3UnifiedShotQueueReferenceToVideo": "H3 分镜队列 · 普通 / 一镜到底",
    "H3UnifiedEstimateUNETLoader": "H3 主模型加载 · 显存估算式",
    "H3UnifiedVRAMTrace": "H3 采样显存诊断",
    "H3UnifiedReferenceVideo": "H3 参考视频 · 选文件与预览",
    "H3UnifiedReferenceSeconds": "H3 参考时长 · 秒",
    "H3UnifiedResultPreview": "H3 成片视频预览",
}
WEB_DIRECTORY = "./web"
__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
