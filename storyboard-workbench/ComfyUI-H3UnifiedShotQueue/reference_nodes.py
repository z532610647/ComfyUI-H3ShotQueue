"""Optional canvas controls for manually supplied reference media."""
import math

VIDEO = "H3UnifiedReferenceVideo"
TIME = "H3UnifiedReferenceSeconds"
PREVIEW = "H3UnifiedResultPreview"
INPUTS = {
    "manual_reference_video": (VIDEO, "file", "", (str,)),
    "manual_reference_seconds": (TIME, "seconds", 0.0, (float, int)),
}


class H3UnifiedReferenceVideo:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"file": ("STRING", {"default": ""})}}
    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("参考视频文件",)
    FUNCTION = "value"
    CATEGORY = "H3/参考与预览"

    def value(self,file):
        return (file,)


class H3UnifiedReferenceSeconds:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"seconds": ("FLOAT", {"default":0, "min":0, "max":149, "step":0.1})}}
    RETURN_TYPES = ("FLOAT",)
    RETURN_NAMES = ("参考秒数",)
    FUNCTION = "value"
    CATEGORY = "H3/参考与预览"

    def value(self,seconds):
        return (seconds,)


class H3UnifiedResultPreview:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {}}
    RETURN_TYPES = ()
    FUNCTION = "show"
    CATEGORY = "H3/参考与预览"

    def show(self):
        return ()


def reference_config(prompt,node_id):
    """Resolve just our two optional widgets, without executing upstream media loaders."""
    inputs=prompt[node_id]["inputs"]
    settings={}
    for key,(kind,widget,default,types) in INPUTS.items():
        value=inputs.pop(key,default)
        if isinstance(value,list):
            if len(value)!=2 or value[1]!=0:
                raise ValueError("无效的参考节点连线")
            source=prompt.get(str(value[0]),{})
            if source.get("class_type")!=kind:
                raise ValueError("请使用随包的 H3 参考视频 / H3 参考时长节点")
            value=source.get("inputs",{}).get(widget,default)
        if type(value) not in types:
            raise ValueError("参考节点的值必须直接填写")
        settings[key]=value
    video=settings["manual_reference_video"].strip()
    seconds=settings["manual_reference_seconds"]
    if not math.isfinite(seconds) or not 0<=seconds<=149:
        raise ValueError("参考时长须为 0–149 秒")
    return video,seconds


def apply_reference(shot, video, seconds):
    if video and not (shot.get("reference_video") or any(shot.get("videos") or [])):
        shot["reference_video"]=video
    if seconds and (shot.get("reference_video") or shot.get("videos")):
        shot["reference_limit_seconds"]=seconds
