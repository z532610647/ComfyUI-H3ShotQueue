"""Bounded CPU media windows and frame/sample-accurate assembly."""
import math
import shutil
import subprocess
from pathlib import Path
import av

def ffmpeg():
    found = shutil.which("ffmpeg")
    if found:
        return found
    from imageio_ffmpeg import get_ffmpeg_exe
    return get_ffmpeg_exe()

def run(args, capture=False):
    p = subprocess.run([ffmpeg(),"-nostdin","-v","error","-y",*map(str,args)],
                       stdout=subprocess.PIPE if capture else subprocess.DEVNULL,
                       stderr=subprocess.PIPE)
    if p.returncode:
        raise RuntimeError(p.stderr.decode(errors="replace")[-1500:])
    return p.stdout

def duration(path):
    with av.open(str(path)) as c:
        if not c.streams.video:
            raise ValueError(f"素材没有视频轨：{path.name}")
        s = c.streams.video[0]
        if s.duration is None or not s.time_base:
            raise ValueError(f"缺少视频轨时长：{path.name}；请转存为 MP4 后重新导入")
        return float(s.duration*s.time_base)

def check_video(path, expected=None):
    with av.open(str(path)) as c:
        s = c.streams.video[0]
        if s.average_rate != 24:
            raise ValueError("SaveVideo 必须使用 24 fps")
        n = sum(1 for _ in c.decode(s))
    if expected is not None and n != expected:
        raise ValueError(f"视频帧数错误：{n}，预期 {expected}")
    return n

def trim(raw, target, audio, part):
    a, b = part["overlap"],part["overlap"]+part["keep"]
    run(["-i",raw,"-an","-vf",f"trim=start_frame={a}:end_frame={b},setpts=PTS-STARTPTS",
         "-c:v","libx264","-crf","0","-pix_fmt","yuv420p",target])
    check_video(target,part["keep"])
    if audio is not None:
        with av.open(str(raw)) as c:
            has_audio = bool(c.streams.audio)
        source = ["-i",raw] if has_audio else ["-f","lavfi","-i","anullsrc=r=48000:cl=stereo"]
        run([*source,"-vn","-af",f"aresample=48000,apad,atrim=start_sample={a*2000}:end_sample={b*2000},asetpts=PTS-STARTPTS",
             "-ar","48000","-ac","2","-c:a","pcm_s16le",audio])

def join(folder, count, frames, generated_audio, final_audio):
    for key, extension in (("part","mp4"),("audio","wav")):
        if key == "audio" and not generated_audio:
            continue
        (folder/f"{key}.txt").write_text("".join(f"file '{key}_{i:03d}.{extension}'\n" for i in range(count)),encoding="ascii")
    tmp, final = folder/"final.tmp.mp4", folder/"final.mp4"
    args = ["-f","concat","-safe","1","-i",folder/"part.txt"]
    if generated_audio or final_audio:
        args += ["-i",final_audio] if final_audio else ["-f","concat","-safe","1","-i",folder/"audio.txt"]
        args += ["-map","0:v:0","-map","1:a:0","-af",f"aresample=48000,apad,atrim=end_sample={frames*2000}","-c:a","aac"]
    else:
        args += ["-an"]
    run([*args,"-c:v","libx264","-crf","18","-pix_fmt","yuv420p","-movflags","+faststart",tmp])
    check_video(tmp,frames)
    tmp.replace(final)
    return final
