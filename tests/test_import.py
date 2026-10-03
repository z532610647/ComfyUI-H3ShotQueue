import io
import json
import tempfile
import unittest
import zipfile
import importlib.util
import sys
import types
from pathlib import Path
root=Path(__file__).resolve().parents[1]
pkg=types.ModuleType('h3importtest');pkg.__path__=[str(root)];sys.modules[pkg.__name__]=pkg
from h3importtest.import_bundle import import_project

class ImportTests(unittest.TestCase):
    def bundle(self, shots, files):
        data=io.BytesIO()
        with zipfile.ZipFile(data,'w') as archive:
            archive.writestr('shots.json',json.dumps({'shots':shots}))
            for name,content in files.items():archive.writestr(name,content)
        data.seek(0);return data
    def test_hundred_shots_dedup_prompt_file(self):
        shots=[{'prompt_file':'prompts/a.txt','images':['images/a.png','images/b.png'],'audios':['audio/a.wav'],'duration_seconds':5} for _ in range(100)]
        with tempfile.TemporaryDirectory() as directory:
            result=import_project(self.bundle(shots,{'prompts/a.txt':'镜头提示词','images/a.png':b'png','images/b.png':b'png','audio/a.wav':b'wav'}),'project.zip',directory)
            self.assertEqual(len(result['shots']),100)
            self.assertEqual(len(result['assets']['images']),1)
            self.assertEqual(result['shots'][0]['prompt'],'镜头提示词')
            self.assertTrue((Path(directory)/result['shots'][0]['audios'][0]).exists())
    def test_reject_traversal_and_missing(self):
        for files,refs in [({'../escape.png':b'x'},[]),({},['missing.png'])]:
            with tempfile.TemporaryDirectory() as directory:
                with self.assertRaises((ValueError,KeyError)):
                    import_project(self.bundle([{'prompt':'x','images':refs}],files),'x.zip',directory)
                self.assertEqual(list(Path(directory).iterdir()),[])
    def test_json_existing_and_invalid_duration(self):
        with tempfile.TemporaryDirectory() as directory:
            Path(directory,'a.png').write_bytes(b'original')
            raw=[{'prompt':'x','images':['a.png']}]
            result=import_project(io.BytesIO(json.dumps(raw).encode()),'x.json',directory)
            self.assertEqual(result['shots'][0]['images'],['a.png'])
            raw[0]['duration_seconds']=-1
            with self.assertRaises(ValueError):import_project(io.BytesIO(json.dumps(raw).encode()),'x.json',directory)
            self.assertEqual(Path(directory,'a.png').read_bytes(),b'original')

if __name__=='__main__':unittest.main(verbosity=2)
