from .nodes import H3ShotQueueReferenceToVideo
from . import queue_control

NODE_CLASS_MAPPINGS = {"H3ShotQueueReferenceToVideo": H3ShotQueueReferenceToVideo}
NODE_DISPLAY_NAME_MAPPINGS = {"H3ShotQueueReferenceToVideo": "H3 分镜队列参考转视频"}
WEB_DIRECTORY = "./web"
__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
