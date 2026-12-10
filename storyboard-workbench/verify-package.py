import hashlib,json,sys,zipfile
from pathlib import Path
def verify(path):
 with zipfile.ZipFile(path) as z:
  raw=z.read('manifest.json');m=json.loads(raw)
  assert hashlib.sha256(raw).hexdigest()==z.read('manifest.sha256').decode().split()[0]
  assert m['format']=='shot-image-reference' and m['kind']=='confirmed'
  ids=set()
  for a in m['assets']+m['voices']:
   data=z.read(a['path']);assert len(data)==a['size_bytes'];assert hashlib.sha256(data).hexdigest()==a['sha256']
   if a in m['assets']:ids.add(a['id'])
  for s in m['shots']:
   assert set(s['images'])<=ids and set(s['review_images'])<=ids
   assert not set(s['images'])&set(s['review_images'])
   assert [r['asset_id'] for r in s['image_roles']]==s['images']
   assert s['text']==s['original_text']
  return m
if __name__=='__main__':
 m=verify(sys.argv[1]);print(json.dumps({'verified':True,'shots':len(m['shots']),'images':len(m['assets']),'voices':len(m['voices']),'bindings':sum(len(s['images']) for s in m['shots']),'handdrawn':sum(len(s['review_images']) for s in m['shots'])},ensure_ascii=False))
