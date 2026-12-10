"""Data-only JSON/ZIP importer. Never extracts arbitrary archive paths."""
import copy
import hashlib
import json
import os
import stat
import tempfile
import zipfile
from pathlib import Path, PurePosixPath

from .manifest import input_file, parse_shots

EXTENSIONS = {
    'videos': {'.mp4', '.mov', '.mkv', '.webm', '.m4v'},
    'images': {'.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff'},
    'audios': {'.wav', '.mp3', '.flac', '.ogg', '.m4a', '.aac', '.opus'},
}
MAX_FILE = 512 * 1024 * 1024


def safe_name(name):
    if not isinstance(name, str) or not name or '\\' in name or ':' in name or '\x00' in name:
        raise ValueError('素材路径必须是使用 / 的相对路径')
    path = PurePosixPath(name)
    if path.is_absolute() or '..' in path.parts:
        raise ValueError('导入路径不能指向包外')
    return path.as_posix()


def import_project(stream, filename, input_root):
    root = Path(input_root).resolve()
    archive = None
    try:
        if filename.lower().endswith('.zip'):
            archive = zipfile.ZipFile(stream)
            entries = archive.infolist()
            if len(entries) > 10000 or sum(i.file_size for i in entries) > 4 * 1024**3:
                raise ValueError('ZIP 超过 10000 项或解压总量超过 4GB')
            names = set()
            for entry in entries:
                name = safe_name(entry.filename)
                if name in names:
                    raise ValueError('ZIP 包含重复路径')
                names.add(name)
                if stat.S_ISLNK(entry.external_attr >> 16):
                    raise ValueError('ZIP 不接受符号链接')
                if entry.file_size > MAX_FILE:
                    raise ValueError('单个文件不能超过 512MB')
            if 'shots.json' not in names or archive.getinfo('shots.json').file_size > 8 * 1024**2:
                raise ValueError('ZIP 根目录需要 shots.json（不超过 8MB）')
            raw = archive.read('shots.json')
        elif filename.lower().endswith('.json'):
            raw = stream.read(8 * 1024**2 + 1)
            if len(raw) > 8 * 1024**2:
                raise ValueError('JSON 不能超过 8MB')
        else:
            raise ValueError('仅支持 JSON 或 ZIP 文件')
        document = json.loads(raw.decode('utf-8-sig'))
        shots = copy.deepcopy(document if isinstance(document, list) else document.get('shots'))
        if not isinstance(shots, list) or not 1 <= len(shots) <= 10000:
            raise ValueError('需要 1 至 10000 个镜头')
        library = copy.deepcopy(document.get('assets', {})) if isinstance(document, dict) else {}
        if not isinstance(library, dict):
            raise ValueError('assets 必须为对象')
        for key in EXTENSIONS:
            library.setdefault(key, [])
            if not isinstance(library[key], list):
                raise ValueError('assets 中的 images/audios 必须为数组')
        for i, shot in enumerate(shots):
            if not isinstance(shot, dict):
                raise ValueError('每个镜头必须是对象')
            shot.setdefault('name', f'镜头 {i+1}')
            shot.setdefault('filename_prefix', 'minimax')
            if not isinstance(shot['name'], str):
                raise ValueError('镜头名称必须为字符串')
            if 'prompt_file' in shot:
                if 'prompt' in shot:
                    raise ValueError('prompt 与 prompt_file 只能填写一项')
                name = safe_name(shot.pop('prompt_file'))
                if not name.lower().endswith('.txt'):
                    raise ValueError('prompt_file 必须是 UTF-8 txt 文件')
                if archive:
                    if archive.getinfo(name).file_size > 1024**2:
                        raise ValueError('单镜头提示词文件过大')
                    shot['prompt'] = archive.read(name).decode('utf-8-sig')
                else:
                    path = input_file(name, root)
                    if path.stat().st_size > 1024**2:
                        raise ValueError('单镜头提示词文件过大')
                    shot['prompt'] = path.read_text(encoding='utf-8-sig')
            if 'reference_video' in shot:
                if 'videos' in shot:
                    raise ValueError('reference_video 与 videos 只能填写一项')
                shot['videos'] = [shot.pop('reference_video')]
            if not isinstance(shot.get('videos', []), list) or len(shot.get('videos', [])) > 1:
                raise ValueError('每镜最多一个视频参考')
            if shot.get('final_audio'):
                library['audios'].append(shot['final_audio'])
            for key in EXTENSIONS:
                shot.setdefault(key, [])
        parse_shots(shots)
        wanted = {}
        for key, extensions in EXTENSIONS.items():
            references = library[key] + [name for shot in shots for name in shot[key] if name]
            unique = []
            for original in references:
                name = safe_name(original)
                if PurePosixPath(name).suffix.lower() not in extensions:
                    raise ValueError(f'不支持的 {key} 素材: {name}')
                if archive:
                    entry = archive.getinfo(name)
                    if entry.is_dir():
                        raise ValueError('素材不能是目录')
                else:
                    input_file(name, root)
                wanted[original] = name
                if original not in unique:
                    unique.append(original)
            library[key] = unique
        # All references and prompts have been validated before storing files.
        mapped = {}
        for original, name in wanted.items():
            if not archive:
                mapped[original] = name
                continue
            destination = (root / 'h3longtake' / 'imported').resolve()
            if not destination.is_relative_to(root):
                raise ValueError('导入目录必须位于 input 内')
            destination.mkdir(parents=True, exist_ok=True)
            temporary = None
            try:
                digest = hashlib.sha256()
                with tempfile.NamedTemporaryFile(dir=destination, delete=False) as output, archive.open(name) as source:
                    temporary = Path(output.name)
                    while chunk := source.read(1024**2):
                        digest.update(chunk)
                        output.write(chunk)
                target = destination / (digest.hexdigest() + PurePosixPath(name).suffix.lower())
                if target.is_symlink():
                    raise ValueError('导入目标不能为符号链接')
                if not target.exists():
                    os.replace(temporary, target)
                mapped[original] = target.relative_to(root).as_posix()
            finally:
                if temporary and temporary.exists():
                    temporary.unlink()
        for shot in shots:
            if shot.get('final_audio'):
                shot['final_audio'] = mapped[shot['final_audio']]
            for key in EXTENSIONS:
                shot[key] = [mapped[name] if name else None for name in shot[key]]
        for key in EXTENSIONS:
            library[key] = list(dict.fromkeys(mapped[name] for name in library[key]))
        return {'shots': shots, 'assets': library}
    finally:
        if archive:
            archive.close()
