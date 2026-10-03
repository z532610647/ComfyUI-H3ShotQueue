"""Run with Python + aiohttp + PyAV; no H3 models required.

ComfyUI/model boundaries are simulated. MP4 encode/decode uses real PyAV.
"""
import asyncio
import importlib
import json
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

import av
from aiohttp import web

ROOT = Path(__file__).resolve().parents[1]
TEMP = tempfile.TemporaryDirectory()
MEDIA = Path(TEMP.name)
EVENTS = []
CALLS = []
POSITIVE, LATENT = object(), object()


def module(name, **attrs):
    value = types.ModuleType(name)
    value.__dict__.update(attrs)
    sys.modules[name] = value
    return value


class FakeExecutor:
    def __init__(self):
        self.reset()

    def reset(self):
        self.success = True
        self.status_messages = []
        self.caches = {}
        EVENTS.append('reset')

    def add_message(self, event, data, broadcast=False):
        self.status_messages.append((event, data))

    def execute(self, prompt, prompt_id, *args, **kwargs):
        EVENTS.append('native_complete')
        self.status_messages.append(('execution_success', {}))
        self.history_result = {'outputs': {'2': {'images': [
            {'filename': 'shot_00001_.mp4', 'subfolder': '', 'type': 'output'}]}}}


class FakeQueue:
    def __init__(self):
        self.history = {}

    def get_history(self, key):
        return {key: self.history[key]} if key in self.history else {}

    def get_current_queue(self):
        return [], []


SERVER = types.SimpleNamespace(routes=web.RouteTableDef(), prompt_queue=FakeQueue(), send_sync=lambda *args: None)
module('folder_paths', get_input_directory=lambda: str(MEDIA), get_output_directory=lambda: str(MEDIA))
module('execution', PromptExecutor=FakeExecutor)
module('server', PromptServer=types.SimpleNamespace(instance=SERVER))
module('comfy', __path__=[])
module('comfy.model_management', unload_all_models=lambda: EVENTS.append('unload'),
       soft_empty_cache=lambda: EVENTS.append('empty_cache'))
module('nodes', MAX_RESOLUTION=16384, LoadImage=lambda: types.SimpleNamespace(load_image=lambda name: ('image:' + name, None)))
module('comfy_extras', __path__=[])
module('comfy_extras.nodes_audio', LoadAudio=types.SimpleNamespace(execute=lambda name: ('audio:' + name,)))


def native_h3(**kwargs):
    CALLS.append({k: dict(v) if isinstance(v, dict) else v for k, v in kwargs.items()})
    return POSITIVE, LATENT


module('comfy_extras.nodes_minimax_h3', MiniMaxH3ReferenceToVideo=types.SimpleNamespace(execute=native_h3))
package = module('h3test', __path__=[str(ROOT)])
manifest = importlib.import_module('h3test.manifest')
node_module = importlib.import_module('h3test.nodes')
control = importlib.import_module('h3test.queue_control')


def shot(**overrides):
    return dict({'prompt': 'test', 'images': [], 'audios': [], 'filename_prefix': 'shot'}, **overrides)


def prompt(token='token'):
    return {'1': {'class_type': control.TYPE, 'inputs': {'run_token': token}},
            '2': {'class_type': 'SaveVideo', 'inputs': {'filename_prefix': ['1', 2]}}}


def make_video(path):
    with av.open(str(path), 'w') as container:
        stream = container.add_stream('mpeg4', rate=24)
        stream.width = stream.height = 32
        stream.pix_fmt = 'yuv420p'
        for _ in range(3):
            frame = av.VideoFrame(32, 32, 'yuv420p')
            for plane in frame.planes:
                plane.update(bytes(plane.buffer_size))
            for packet in stream.encode(frame):
                container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)


class ContractTests(unittest.TestCase):
    def setUp(self):
        EVENTS.clear(); CALLS.clear(); control.TICKETS.clear()
        SERVER.prompt_queue = FakeQueue()

    def test_native_delegation_exact_objects_and_slot_order(self):
        for name in ('a.png', 'b.png', 'c.wav'):
            (MEDIA / name).write_bytes(b'test')
        result = node_module.H3ShotQueueReferenceToVideo().execute(
            'clip', 'vae', 'audio_vae', 1344, 768, 124, 'max',
            json.dumps([shot(images=[None, 'a.png', 'b.png'], audios=['c.wav']), shot(prompt='unused')]), 0,
            **{'ref_videos.ref_video_0': 'video', 'ref_video_audios.ref_video_audio_0': 'soundtrack'})
        self.assertIs(result[0], POSITIVE); self.assertIs(result[1], LATENT)
        self.assertRegex(result[2], r'^minimax\d{12}-00-001$')
        self.assertEqual(len(CALLS), 1)
        self.assertEqual(CALLS[0]['ref_images'], {'ref_image_1': 'image:a.png', 'ref_image_2': 'image:b.png'})
        self.assertEqual(CALLS[0]['ref_audios'], {'ref_audio_0': 'audio:c.wav'})
        self.assertEqual(CALLS[0]['ref_videos'], {'ref_video_0': 'video'})
        self.assertEqual(CALLS[0]['ref_video_audios'], {'ref_video_audio_0': 'soundtrack'})
        self.assertEqual(CALLS[0]['prompt'], 'test')
        self.assertEqual(CALLS[0]['ref_image_size'], 'max')

    def test_contract(self):
        cls = node_module.H3ShotQueueReferenceToVideo
        self.assertEqual(cls.RETURN_TYPES, ('CONDITIONING', 'LATENT', 'STRING', 'INT'))
        for name, kind in [('clip', 'CLIP'), ('vae', 'VAE'), ('audio_vae', 'VAE'), ('width', 'INT'), ('height', 'INT'), ('length', 'INT')]:
            self.assertEqual(cls.INPUT_TYPES()['required'][name][0], kind)
        self.assertEqual(cls.INPUT_TYPES()['required']['ref_image_size'][0], ['match', 'max'])

    def test_manifest_limits_and_path_validation(self):
        for value in [[], [shot(images=['x'] * 8)], [shot(audios=['x'] * 4)], [shot(filename_prefix='../x')],
                      [shot(filename_prefix='C:/x')], [shot(prompt=None)]]:
            with self.subTest(value=value), self.assertRaises(ValueError):
                manifest.parse_shots(value)
        with self.assertRaises(ValueError):
            manifest.input_file('../outside', MEDIA)

    def test_assets_exclude_cache_but_keep_uploaded_sources(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name in ['clipspace/mask.png', 'nested/cache/a.png', 'pasted/image.png',
                         '.hidden/x.jpg', 'comfy_temp_12.png', 'h3shotqueue/hero.png', 'voice.wav']:
                p = root / name; p.parent.mkdir(parents=True, exist_ok=True); p.write_bytes(b'x')
            self.assertEqual(control.list_assets(root), {'images': ['h3shotqueue/hero.png'], 'audios': ['voice.wav']})

    def test_missing_media_fails_before_native(self):
        with self.assertRaises(ValueError):
            node_module.H3ShotQueueReferenceToVideo().execute('c', 'v', 'a', 32, 32, 5, 'match',
                json.dumps([shot(images=['missing.png'])]), 0)
        self.assertEqual(CALLS, [])

    def test_duration_matches_original_formula(self):
        for seconds in (0.01, 3, 5, 6, 7, 8.125, 24, 149):
            expected = max(5, round(seconds * 24)) + (5 - max(5, round(seconds * 24)) % 17) % 17
            self.assertEqual(manifest.shot_length(shot(duration_seconds=seconds), 124), expected)
        self.assertEqual(manifest.shot_length(shot(), 73), 73)
        for bad in (0, -1, True, float('nan'), 151):
            with self.assertRaises(ValueError): manifest.shot_length(shot(duration_seconds=bad),124)

    def test_final_result_event_matches_success_history(self):
        ticket = {'save_ids': ['2'], 'prefix': 'shot'}
        control.TICKETS['token'] = ticket
        executor = FakeExecutor()
        def finalize(outputs, ids, files, prefix):
            outputs['2']['images'][0]['filename'] = 'final.mp4'
            return ['final.mp4']
        with patch.object(control, 'verify_mp4', return_value=['shot_00001_.mp4']), patch.object(control, 'finalize_filename', finalize), patch.object(SERVER, 'send_sync') as send:
            executor.execute(prompt(), 'p')
            self.assertTrue(executor.success)
            self.assertEqual(executor.history_result['outputs']['2']['images'][0]['filename'], 'final.mp4')
            args = send.call_args.args
            self.assertEqual(args[0], 'executed')
            self.assertEqual(args[1]['prompt_id'], 'p')
            self.assertEqual(args[1]['output']['images'][0]['filename'], 'final.mp4')
            self.assertTrue(ticket['verified'])
            self.assertTrue(ticket['cleaned'])

    def test_locked_alias_keeps_success_and_final_history(self):
        prefix = 'minimax260918184239-00-031'
        with tempfile.TemporaryDirectory() as directory, patch.object(control.folder_paths, 'get_output_directory', return_value=directory):
            root = Path(directory)
            source = root / (prefix + '_00001_.mp4')
            source.write_bytes(b'verified')
            entry = {'filename': source.name, 'subfolder': '', 'type': 'output'}
            outputs = {'2': {'images': [entry]}}
            with patch.object(Path, 'unlink', side_effect=PermissionError(32, 'file in use')), patch.object(control.threading, 'Timer') as timer:
                result = control.finalize_filename(outputs, ['2'], [source.name], prefix)
                timer.return_value.start.assert_called_once()
            self.assertEqual(entry['filename'], prefix + '.mp4')
            self.assertTrue(source.exists())
            self.assertEqual((root / result[0]).read_bytes(), b'verified')
            control.cleanup_save_alias(source, root / result[0])
            self.assertFalse(source.exists())
            self.assertTrue((root / result[0]).exists())

    def test_exact_filename_and_collision(self):
        prefix = 'minimax260918143025-02-008'
        with tempfile.TemporaryDirectory() as directory, patch.object(control.folder_paths, 'get_output_directory', return_value=directory):
            root = Path(directory)
            original = root / (prefix + '_00001_.mp4')
            original.write_bytes(b'verified-video')
            entry = {'filename': original.name, 'subfolder': '', 'type': 'output'}
            outputs = {'2': {'images': [entry]}}
            result = control.finalize_filename(outputs, ['2'], [original.name], prefix)
            self.assertEqual(result, [prefix + '.mp4'])
            self.assertEqual(entry['filename'], prefix + '.mp4')
            self.assertFalse(original.exists())
            self.assertEqual((root / result[0]).read_bytes(), b'verified-video')
            original.write_bytes(b'new-video')
            with self.assertRaises(ValueError):
                control.finalize_filename(outputs, ['2'], [original.name], prefix)
            self.assertEqual(original.read_bytes(), b'new-video')
            self.assertEqual((root / result[0]).read_bytes(), b'verified-video')

    def test_timestamp_and_frozen_filename(self):
        from datetime import datetime
        with patch.object(manifest, 'datetime') as clock:
            clock.now.return_value=datetime(2026,9,15,16,30,25)
            self.assertEqual(manifest.dated_prefix(),'minimax260915163025')
            self.assertEqual(manifest.output_prefix(shot()),'minimax260915163025-00-001')
            self.assertEqual(manifest.numbered_prefix(shot(name='场景02_镜头008'), 4),'minimax260915163025-02-008')
            self.assertEqual(manifest.numbered_prefix(shot(name='未命名'), 11),'minimax260915163025-00-012')
            self.assertEqual(manifest.numbered_prefix(shot(name='场景02_镜头008', shot_number=15, scene_number=3)),'minimax260915163025-03-015')
            frozen=shot(filename_prefix='minimax260915163024',_filename_run_token='abc')
            self.assertEqual(manifest.output_prefix(frozen,'abc'),'minimax260915163024')

    def test_disabled_image_is_not_loaded_and_duration_reaches_native(self):
        result = node_module.H3ShotQueueReferenceToVideo().execute('c','v','a',32,32,124,'match',
            json.dumps([shot(images=['missing.png'], images_enabled=[False],duration_seconds=3)]),0)
        self.assertEqual(CALLS[-1]['ref_images'],{})
        self.assertEqual(CALLS[-1]['length'],73)
        self.assertEqual(result[3],73)
        self.assertIs(result[0],POSITIVE)

    def test_real_mp4_and_corruption(self):
        path = MEDIA / 'shot_00001_.mp4'; make_video(path)
        outputs = {'2': {'images': [{'filename': path.name, 'subfolder': '', 'type': 'output'}]}}
        self.assertEqual(control.verify_mp4(outputs, ['2'], 'shot'), [path.name])
        path.write_bytes(path.read_bytes()[:24])
        with self.assertRaises(Exception):
            control.verify_mp4(outputs, ['2'], 'shot')

    def test_missing_wrong_prefix_and_non_mp4_stop(self):
        for name in ('other_00001_.mp4', 'shot_00001_.webm', 'shot_missing.mp4'):
            with self.subTest(name=name), self.assertRaises(ValueError):
                control.verify_mp4({'2': {'images': [{'filename': name, 'type': 'output'}]}}, ['2'], 'shot')

    def test_executor_barrier_order_and_history_preserved(self):
        ticket = {'save_ids': ['2'], 'prefix': 'shot'}
        control.TICKETS['token'] = ticket
        executor = FakeExecutor(); EVENTS.clear()
        def verify(*args):
            EVENTS.append('verify'); return ['file.mp4']
        with patch.object(control, 'verify_mp4', verify), patch.object(control, 'finalize_filename', side_effect=lambda outputs, ids, files, prefix: files):
            executor.execute(prompt(), 'p')
        self.assertEqual(EVENTS, ['native_complete', 'verify', 'reset', 'unload', 'empty_cache'])
        self.assertTrue(ticket['verified'] and ticket['cleaned'] and ticket['done'])
        self.assertTrue(executor.success)
        self.assertEqual(executor.status_messages, [('execution_success', {})])
        self.assertIn('2', executor.history_result['outputs'])

    def test_unmanaged_prompt_not_reset(self):
        executor = FakeExecutor(); EVENTS.clear()
        executor.execute(prompt('ordinary'), 'p')
        self.assertEqual(EVENTS, ['native_complete'])

    def test_corrupt_video_sets_failure_and_cleans(self):
        ticket = {'save_ids': ['2'], 'prefix': 'shot'}
        control.TICKETS['token'] = ticket
        executor = FakeExecutor()
        with patch.object(control, 'verify_mp4', side_effect=ValueError('bad mp4')):
            executor.execute(prompt(), 'p')
        self.assertFalse(executor.success)
        self.assertIn('bad mp4', ticket['error'])
        self.assertTrue(ticket['cleaned'])

    def test_cleanup_failure_blocks(self):
        ticket = {'save_ids': ['2'], 'prefix': 'shot'}
        control.TICKETS['token'] = ticket
        with patch.object(control, 'verify_mp4', return_value=['ok.mp4']), \
             patch.object(control.mm, 'soft_empty_cache', side_effect=RuntimeError('oom')):
            FakeExecutor().execute(prompt(), 'p')
        self.assertTrue(ticket['done'])
        self.assertFalse(ticket.get('cleaned', False))
        self.assertIn('oom', ticket['error'])


class QueueTests(unittest.IsolatedAsyncioTestCase):
    async def test_start_defaults_to_first_even_when_last_is_selected(self):
        await self.check_start({}, 0)

    async def test_explicit_continuation_uses_selected_start(self):
        await self.check_start({'start_index': 2}, 2)

    async def test_single_api_sets_one_shot_range(self):
        await self.check_start({'start_index': 1, 'mode': 'single'}, 1)

    async def check_start(self, extra, expected):
        control.ACTIVE = None
        data = prompt()
        data['1']['inputs'].update(shots_json=json.dumps([shot(), shot(), shot()]), shot_index=2)
        async def validate(*args): return True, None, ['2'], {}
        async def drive(run, *args):
            self.assertEqual(run['start'], expected)
            self.assertEqual(run['end'], expected+1 if extra.get('mode')=='single' else 3)
            run['prompt_id'] = 'real-first-prompt'
            run['phase'] = 'complete'
            control.ACTIVE = None
        class Request:
            async def json(self): return {'prompt': data, 'node_id': '1', **extra}
        handler = next(r.handler for r in SERVER.routes if r.path == '/h3shotqueue/start')
        with patch.object(control.execution, 'validate_prompt', validate, create=True), patch.object(control, 'drive', drive):
            response = await handler(Request())
        self.assertEqual(response.status, 200)
        self.assertEqual(json.loads(response.body)['prompt_id'], 'real-first-prompt')

    async def scenario(self, failure=None, cancel=False, single=False):
        EVENTS.clear(); control.TICKETS.clear(); SERVER.prompt_queue = FakeQueue()
        run = {'id': 'c60cfc37-02fd-49a6-95bc-a9f2d4b72301', 'start': 0, 'cancel': False, 'completed': []}
        if single: run['end']=1
        submitted = []
        async def submit(payload):
            if submitted:
                self.assertEqual(EVENTS[-1], 'history_done')
            data = payload['prompt']['1']['inputs']
            self.assertEqual(len(json.loads(data['shots_json'])), 1)
            self.assertEqual(data['shot_index'], 0)
            submitted.append(payload)
            pid = str(len(submitted))
            executor = FakeExecutor()
            await asyncio.to_thread(executor.execute, payload['prompt'], pid)
            SERVER.prompt_queue.history[pid] = {'status': {'completed': executor.success,
                'status_str': 'success' if executor.success else 'error'}}
            EVENTS.append('history_done')
            if cancel:
                run['cancel'] = True
            return pid
        def verify(*args):
            EVENTS.append('verify')
            if failure:
                raise ValueError(failure)
            return ['ok.mp4']
        with patch.object(control, 'native_submit', submit), patch.object(control, 'verify_mp4', verify), patch.object(control, 'finalize_filename', side_effect=lambda outputs, ids, files, prefix: files):
            await control.drive(run, prompt(), '1', [shot(), shot(prompt='second')], {}, 'client')
        return run, submitted

    async def test_next_prompt_only_after_verified_cleaned_and_history_done(self):
        run, submitted = await self.scenario()
        self.assertEqual(run['phase'], 'complete')
        self.assertEqual(len(submitted), 2)
        self.assertEqual(len(run['completed']), 2)

    async def test_single_only_submits_one_and_verifies_save(self):
        run, submitted = await self.scenario(single=True)
        self.assertEqual(run['phase'], 'complete')
        self.assertEqual(len(submitted), 1)
        self.assertEqual(len(run['completed']), 1)
        self.assertIn('verify', EVENTS)
        self.assertIn('empty_cache', EVENTS)

    async def test_failure_never_submits_second(self):
        run, submitted = await self.scenario(failure='save failed')
        self.assertEqual(run['phase'], 'failed')
        self.assertEqual(len(submitted), 1)

    async def test_cancel_finishes_current_and_never_submits_second(self):
        run, submitted = await self.scenario(cancel=True)
        self.assertEqual(run['phase'], 'cancelled')
        self.assertEqual(len(submitted), 1)
        self.assertEqual(len(run['completed']), 1)


if __name__ == '__main__':
    unittest.main(verbosity=2)
