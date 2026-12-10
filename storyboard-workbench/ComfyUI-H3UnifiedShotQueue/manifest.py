"""Pure validation shared by the node, queue controller and tests."""
import json
import math
import re
from datetime import datetime
from pathlib import PurePosixPath


def dated_prefix():
    return datetime.now().strftime("minimax%y%m%d%H%M%S")


def numbered_prefix(shot, index=0):
    name = str(shot.get('name', ''))
    def number(field, pattern, fallback, width):
        value = str(shot.get(field, ''))
        if not re.fullmatch(r'[0-9]+', value):
            match = re.search(pattern, name, re.IGNORECASE)
            value = match.group(1) if match else str(fallback)
        return value.zfill(width)
    shot_no = number('shot_number', r'(?:镜头|shot)[ _-]*([0-9]+)', index + 1, 3)
    scene_no = number('scene_number', r'(?:场景|场次|场号|场|scene)[ _-]*([0-9]+)', 0, 2)
    return f'{dated_prefix()}-{scene_no}-{shot_no}'


def output_prefix(shot, run_token="", index=0):
    # Freeze at queue submission, so an hour boundary cannot break SaveVideo verification.
    if run_token and shot.get("_filename_run_token") == run_token:
        return shot["filename_prefix"]
    return numbered_prefix(shot, index)


def shot_length(shot, fallback):
    seconds = shot.get("duration_seconds")
    if seconds is None:
        return fallback
    if isinstance(seconds, bool) or not isinstance(seconds, (float, int)) or not math.isfinite(seconds) or not 0 < seconds <= 149:
        raise ValueError("镜头时长必须大于 0 且不超过 149 秒")
    frames = max(5, round(seconds * 24))
    return frames + (5 - frames % 17) % 17


def image_enabled(shot, index):
    flags = shot.get("images_enabled", [])
    return index >= len(flags) or flags[index]


def resolution_mode(shot):
    """Audio references alone do not turn a normal speaking shot into a carrier."""
    mode = shot.get("resolution_mode")
    if mode is not None:
        if not isinstance(mode, str) or mode not in {"picture", "voice", "inherit"}:
            raise ValueError("resolution_mode 必须为 picture、voice 或 inherit")
        return mode
    if shot.get("role") == "voice_carrier" or re.search(r"声音载体|声音分镜", str(shot.get("name", ""))):
        return "voice"
    return "picture"


def generation_mp(shot):
    value = shot.get("generation_mp", 1.2)
    if isinstance(value,bool) or not isinstance(value,(int,float)) or value not in (0.7,1.2):
        raise ValueError("generation_mp 必须为 0.7 或 1.2")
    return value


def shot_resolution(shot, width, height):
    """Explicit per-shot MP; older unified projects retain their 1.2 MP default."""
    for value in (width, height):
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 32:
            raise ValueError("分镜宽高必须是至少32像素的有效数值")
    target = generation_mp(shot) * 1024 * 1024
    ratio = width / height
    aligned_width = max(32, round(math.sqrt(target * ratio) / 32) * 32)
    aligned_height = max(32, round(math.sqrt(target / ratio) / 32) * 32)
    return aligned_width, aligned_height


def parse_shots(value):
    shots = json.loads(value) if isinstance(value, str) else value
    if not isinstance(shots, list) or not shots:
        raise ValueError("镜头清单必须是非空 JSON 数组")
    for i, shot in enumerate(shots):
        if not isinstance(shot, dict):
            raise ValueError(f"镜头 {i + 1} 必须是对象")
        if not isinstance(shot.get("prompt"), str):
            raise ValueError(f"镜头 {i + 1} 缺少 prompt 字符串")
        shot_length(shot, 124)
        resolution_mode(shot)
        generation_mp(shot)
        flags = shot.get("images_enabled", [])
        if not isinstance(flags, list) or len(flags) > 7 or any(type(v) is not bool for v in flags):
            raise ValueError("images_enabled 必须是最多 7 项的布尔数组")
        prefix = shot.get("filename_prefix")
        if not isinstance(prefix, str) or not prefix.strip():
            raise ValueError(f"镜头 {i + 1} 缺少 filename_prefix")
        path = PurePosixPath(prefix.replace("\\", "/"))
        if path.is_absolute() or ".." in path.parts or any(c in prefix for c in ':*?"<>|%'):
            raise ValueError("filename_prefix 必须是 output 下的相对路径，不能含路径穿越或模板")
        for key, limit in (("images", 7), ("audios", 3)):
            values = shot.get(key, [])
            if not isinstance(values, list) or len(values) > limit:
                raise ValueError(f"镜头 {i + 1}: {key} 最多 {limit} 个槽位")
            if any(v is not None and not isinstance(v, str) for v in values):
                raise ValueError(f"{key} 只接受文件名或 null")
    return shots


def input_file(value, root):
    root = root.resolve()
    path = (root / value).resolve()
    if not path.is_relative_to(root) or not path.is_file():
        raise ValueError(f"素材不存在或不在 ComfyUI/input 内: {value}")
    return path


def save_nodes(prompt, node_id):
    ids = [k for k, n in prompt.items() if n.get("class_type") == "SaveVideo"
           and n.get("inputs", {}).get("filename_prefix") == [node_id, 2]]
    if not ids:
        raise ValueError("请将 filename_prefix 输出连接到现有 SaveVideo.filename_prefix")
    return ids
