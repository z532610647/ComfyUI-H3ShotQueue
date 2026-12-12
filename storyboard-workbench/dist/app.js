/* Local-only manuscript editor. Originals live in IndexedDB, never in the document tree. */
(async function(){
'use strict';
const $=s=>document.querySelector(s), C=ManuscriptCore, esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid=()=>crypto.randomUUID(), blank=()=>({uid:uid(),title:'未命名分镜稿',sourceText:'',media:[],voices:[],shots:[]});
let p=blank(), db, tab='image', active='', history=[], timer, typing=false, busy=false;
const cache=new Map(), urls=new Map();
const status=(msg,error=false)=>{$('#status').textContent=msg;$('#status').classList.toggle('error',error);};
const request=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
try{db=await new Promise((resolve,reject)=>{const r=indexedDB.open('storyboard-manuscript-v1',1);r.onupgradeneeded=()=>{r.result.createObjectStore('projects');r.result.createObjectStore('media');};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});const saved=await request(db.transaction('projects').objectStore('projects').get('current'));if(saved){p=saved;try{const response=await fetch('/api/projects/'+encodeURIComponent(p.uid));if(response.ok){const disk=await response.json();if(String(disk.updatedAt||'')>String(p.updatedAt||''))p=disk;}}catch{}if(p.deletedAt)p=blank();active=p.activeShot||'';}}catch(e){status('本机存储不可用，请保存项目包备份。'+e.message,true);}
let diskQueue=Promise.resolve(), diskAssets=new Set();
async function save(force=false){
 if(!force&&!p.shots.length&&!p.media.length&&!p.sourceText&&p.title==='未命名分镜稿'){clearTimeout(timer);$('#save-state').textContent='编辑后自动保存';return;}
 clearTimeout(timer);p.activeShot=active;p.updatedAt=new Date().toISOString();const snapshot=structuredClone(p);$('#save-state').textContent='正在保存…';
 if(db)await new Promise((resolve,reject)=>{const t=db.transaction('projects','readwrite');t.objectStore('projects').put(snapshot,'current');t.objectStore('projects').put(snapshot,'doc:'+snapshot.uid);t.oncomplete=resolve;t.onerror=()=>reject(t.error);});
 $('#save-state').textContent='浏览器缓存已保存 · 正在写入本机文件…';
 diskQueue=diskQueue.catch(()=>{}).then(async()=>{for(const a of snapshot.media){if(diskAssets.has(a.id))continue;const exists=await fetch('/api/media/'+a.id,{method:'HEAD'});if(!exists.ok){const result=await fetch('/api/media/'+a.id,{method:'PUT',body:(await data(a.id)).blob});if(!result.ok)throw Error('原文件缓存失败');}diskAssets.add(a.id);}const response=await fetch('/api/projects/'+encodeURIComponent(snapshot.uid),{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(snapshot)});if(!response.ok)throw Error('本机项目文件保存失败');});
 try{await diskQueue;$('#save-state').textContent='已实时保存 · '+new Date(snapshot.updatedAt).toLocaleTimeString();if(!$('#projects-panel').hidden)await renderProjects();}catch(e){$('#save-state').textContent='浏览器缓存已保存 · 本机文件尚未同步';throw e;}
}
let showingTrash=false;
async function renderProjects(){let documents=[];try{const response=await fetch('/api/projects');if(response.ok)documents=await response.json();}catch{}if(db){const local=await request(db.transaction('projects').objectStore('projects').getAll());for(const d of local.filter(d=>d?.uid&&Array.isArray(d.shots)))if(!documents.some(x=>x.uid===d.uid))documents.push({uid:d.uid,title:d.title,updatedAt:d.updatedAt,shots:d.shots.length,media:d.media.length,deletedAt:d.deletedAt});}
 $('#projects-trash').textContent=showingTrash?'返回项目':'回收站';$('#projects-list').innerHTML=documents.filter(d=>!!d.deletedAt===showingTrash).map(d=>`<div class="stored-project"><b>${esc(d.title)}</b><small>${d.shots}镜 · ${d.media}份素材 · ${esc(d.updatedAt?new Date(d.updatedAt).toLocaleString():'旧缓存')}</small><span class="near-tools">${showingTrash?`<button data-restore-project="${esc(d.uid)}">恢复项目</button>`:`<button data-open-project="${esc(d.uid)}">打开继续编辑</button><button data-delete-project="${esc(d.uid)}" title="移入回收站，可恢复">删除</button>`}</span></div>`).join('')||(showingTrash?'<p>回收站是空的。</p>':'<p>点击立即保存，将当前稿件存入这里。</p>');
}
async function deleteStored(id){
 await save();let record;try{const response=await fetch('/api/projects/'+encodeURIComponent(id));if(response.ok)record=await response.json();}catch{}if(!record&&db)record=(await request(db.transaction('projects').objectStore('projects').getAll())).find(x=>x?.uid===id);if(!record)throw Error('找不到这个项目');
 const response=await fetch('/api/projects/'+encodeURIComponent(id),{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify(record)});if(!response.ok)throw Error('删除失败');const deleted=await response.json();if(p.uid===id){clearTimeout(timer);p=blank();active='';history=[];render();}
 if(db)await new Promise((resolve,reject)=>{const t=db.transaction('projects','readwrite');t.objectStore('projects').put(deleted,'doc:'+id);t.objectStore('projects').put(p,'current');t.oncomplete=resolve;t.onerror=()=>reject(t.error);});await renderProjects();status('项目已移入回收站，可点击回收站恢复。图片和音频原文件保留。');
}
async function restoreStored(id){const response=await fetch('/api/projects/'+encodeURIComponent(id)+'/restore',{method:'POST'});if(!response.ok)throw Error('恢复失败');const restored=await response.json();if(db){const t=db.transaction('projects','readwrite');t.objectStore('projects').put(restored,'doc:'+id);}await renderProjects();status('项目已恢复。点击返回项目即可打开继续编辑。');}
$('#projects-trash').onclick=async()=>{showingTrash=!showingTrash;await renderProjects();};
document.addEventListener('click',e=>{const del=e.target.closest('[data-delete-project]'),restore=e.target.closest('[data-restore-project]');if(del)deleteStored(del.dataset.deleteProject).catch(e=>status(e.message,true));if(restore)restoreStored(restore.dataset.restoreProject).catch(e=>status(e.message,true));});
async function openStored(id){await save();let next;try{const response=await fetch('/api/projects/'+encodeURIComponent(id));if(response.ok)next=await response.json();}catch{}if(!next&&db)next=await request(db.transaction('projects').objectStore('projects').get('doc:'+id));if(!next)throw Error('这份项目缓存不存在');if(next.deletedAt)throw Error('项目已在回收站，请先恢复。');await preservePrevious();checkpoint();p=next;active=p.shots.some(s=>s.uid===p.activeShot)?p.activeShot:(p.shots[0]?.uid||'');history=[];render();await save();$('#projects-panel').hidden=true;status('已打开缓存项目，可继续编辑并实时保存。');}
async function preservePrevious(){await save();if(db)await new Promise((resolve,reject)=>{const t=db.transaction('projects','readwrite');t.objectStore('projects').put(p,'previous');t.oncomplete=resolve;t.onerror=()=>reject(t.error);});}
function schedule(){clearTimeout(timer);timer=setTimeout(()=>save().catch(e=>status(e.message,true)),450);}
function checkpoint(){history.push(JSON.stringify(p));if(history.length>30)history.shift();$('#undo').disabled=false;}
function change(fn){checkpoint();fn();render();schedule();}
function shot(){return p.shots.find(s=>s.uid===active)||p.shots[0];}
function newShot(text='',id){return{uid:uid(),id:id||C.uniqueName(p.shots),scene:'',text,director_notes:'',bindings:[],voices:[],duration_seconds:C.estimateDuration(text),generation_mode:'auto',resolution_mode:'picture'};}
function addShot(after,text=''){change(()=>{const s=newShot(text);const i=p.shots.findIndex(x=>x.uid===after);p.shots.splice(i<0?p.shots.length:i+1,0,s);active=s.uid;});focusShot(active);}
function focusShot(id){active=id;p.activeShot=id;schedule();const el=document.getElementById('shot-'+id);if(el)el.scrollIntoView({behavior:'instant',block:'start'});renderOutline();}
const mediaReads = new Map(), mediaUrls = new Map();
async function thumbnail(blob) {
 const bitmap = await createImageBitmap(blob).catch(() => null);
 const fallbackUrl = bitmap ? null : URL.createObjectURL(blob);
 try {
  const image = bitmap || new Image();
  if (fallbackUrl) { image.src = fallbackUrl; await image.decode(); }
  const width = bitmap ? bitmap.width : image.naturalWidth;
  const height = bitmap ? bitmap.height : image.naturalHeight;
  const scale = Math.min(1, 320 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  const thumb = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', .78));
  return {thumb, width, height};
 } finally {
  bitmap?.close();
  if (fallbackUrl) URL.revokeObjectURL(fallbackUrl);
 }
}
async function readMedia(id) {
 let item;
 if (db) {
  try { item = await request(db.transaction('media').objectStore('media').get(id)); } catch {}
 }
 if (item?.blob?.size) return item;
 const asset = p.media.find(a => a.id === id);
 const response = await fetch('/api/media/' + id);
 if (!response.ok) throw Error('无法读取素材：' + (asset?.name || id));
 const blob = new Blob([await response.arrayBuffer()], {type: asset?.mime || 'application/octet-stream'});
 const restored = {blob};
 if (asset?.kind === 'image') {
  try { restored.thumb = (await thumbnail(blob)).thumb; } catch {}
 }
 if (db) {
  try {
   const write = db.transaction('media', 'readwrite').objectStore('media').put(restored, id);
   write.onerror = event => event.preventDefault();
  } catch {}
 }
 return restored;
}
async function data(id) {
 if (cache.has(id)) return cache.get(id);
 if (!mediaReads.has(id)) mediaReads.set(id, readMedia(id).finally(() => mediaReads.delete(id)));
 return mediaReads.get(id);
}
async function mediaUrl(id, original = false) {
 const key = id + (original ? ':original' : ':thumb');
 if (urls.has(key)) return urls.get(key);
 if (!mediaUrls.has(key)) {
  const pending = data(id).then(item => {
   const url = URL.createObjectURL(original ? item.blob : (item.thumb?.size ? item.thumb : item.blob));
   urls.set(key, url);
   return url;
  }).finally(() => mediaUrls.delete(key));
  mediaUrls.set(key, pending);
 }
 return mediaUrls.get(key);
}
const observedMedia = new WeakSet();
const mediaObserver = new IntersectionObserver(entries => {
 for (const {target, isIntersecting} of entries) {
  if (isIntersecting) { mediaObserver.unobserve(target); loadMedia(target); }
 }
}, {rootMargin: '400px 0px'});
async function loadMedia(el) {
 if (!el.isConnected || el.dataset.mediaState === 'loading') return;
 const id = el.dataset.media, image = el.tagName === 'IMG';
 el.dataset.mediaState = 'loading';
 try {
  if (image) {
   try { el.src = await mediaUrl(id); await el.decode(); }
   catch { el.src = await mediaUrl(id, true); await el.decode(); }
  } else {
   el.src = await mediaUrl(id, true);
  }
  el.dataset.mediaState = 'ready';
 } catch {
  el.removeAttribute('src');
  el.dataset.mediaState = 'failed';
  if (image) el.title = '缩略图加载失败，点击重试';
 }
}
function hydrate(scope) {
 for (const el of scope.querySelectorAll('[data-media]')) {
  if (!observedMedia.has(el)) { observedMedia.add(el); mediaObserver.observe(el); }
 }
}
function stopHydrating(scope) {
 for (const el of scope.querySelectorAll('[data-media]')) mediaObserver.unobserve(el);
}
document.addEventListener('click', e => {
 const image = e.target.closest('img[data-media-state="failed"]');
 if (image) { image.removeAttribute('title'); loadMedia(image); }
});
const digest=async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await b.arrayBuffer()))).map(x=>x.toString(16).padStart(2,'0')).join('');
async function addMedia(blob,name){const id=await digest(blob),existing=p.media.find(a=>a.id===id);if(existing)return existing;const isAudio=/^(audio\/)|\.(mp3|wav|m4a|ogg|flac)$/i.test(blob.type+' '+name);const isVideo=/^(video\/)|\.(mp4|mov|webm|m4v)$/i.test(blob.type+' '+name);if(!isAudio&&!isVideo&&!blob.type.startsWith('image/')&&!/\.(png|jpe?g|webp|gif)$/i.test(name))throw Error('只接受图片或音频：'+name);let thumb,width,height,duration_seconds;
if (!isAudio && !isVideo) {
 ({thumb, width, height} = await thumbnail(blob));
} else {duration_seconds=await new Promise(resolve=>{const audio=isVideo?document.createElement('video'):new Audio(),url=URL.createObjectURL(blob);const done=val=>{URL.revokeObjectURL(url);resolve(val);};audio.onloadedmetadata=()=>done(Number.isFinite(audio.duration)?audio.duration:0);audio.onerror=()=>done(0);audio.src=url;});}
const item={blob,thumb};cache.set(id,item);if(db)await new Promise((resolve,reject)=>{const t=db.transaction('media','readwrite');t.objectStore('media').put(item,id);t.oncomplete=resolve;t.onerror=()=>reject(t.error);});const meta={id,name,mime:blob.type,kind:isVideo?'video':isAudio?'audio':'image',category:isVideo?'video':isAudio?'audio':inferCategory(name),size:blob.size,width,height,duration_seconds};p.media.push(meta);if(isAudio)p.voices.push({id:uid(),character:name.replace(/\.[^.]+$/,'').replace(/^音频[-—_\s]*/,''),assetId:id});return meta;}
function bindingHtml(b,i,s){const a=p.media.find(a=>a.id===b.assetId);return`<div class="binding" draggable="true" data-binding="${i}"><img draggable="false" decoding="async" data-media="${esc(b.assetId)}" alt="${esc(a?.name)}"><button class="remove-binding" data-action="remove-image" data-index="${i}" title="移除此镜引用">×</button><button class="zoom" data-action="zoom" data-asset="${esc(b.assetId)}">放大</button><div class="ordinal">${b.role==='handdrawn'?'手绘 · 仅供阅读':'图'+s.bindings.slice(0,i+1).filter(binding=>binding.role!=='handdrawn').length} · ${esc(a?.name)}</div><select data-role="${i}" aria-label="参考图用途">${Object.entries(C.ROLES).map(([k,v])=>`<option value="${k}" ${b.role===k?'selected':''}>${v}</option>`).join('')}</select><textarea rows="2" data-note="${i}" aria-label="参考图说明" placeholder="如：近景起镜 / 拉远后位置">${esc(b.note)}</textarea></div>`;}
function renderShot(s){return`<section class="shot" id="shot-${s.uid}" data-shot="${s.uid}"><div class="shot-head"><span class="handle" draggable="true" title="拖动调整镜头顺序">⠿</span><input class="scene" data-field="scene" value="${esc(s.scene)}" aria-label="场次" placeholder="场次"><input class="shot-id" data-field="id" value="${esc(s.id)}" aria-label="镜号"><div class="actions"><button data-action="up" title="上一位置">↑</button><button data-action="down" title="下一位置">↓</button><button data-action="batch-from" title="从本镜开始批量修改场次与镜号">从此镜编号</button><button data-action="add">＋ 后插</button><button data-action="copy" class="secondary">复制</button><button data-action="delete">删除</button></div></div><div class="field-title"><label>分镜原文 / 动作与对白</label><button data-action="split">从光标处分镜</button></div><textarea class="original" data-field="text" aria-label="${esc(s.id)} 分镜原文" placeholder="把这个镜头对应的原文放在这里">${esc(s.text)}</textarea>${imageLanes(s)}<div class="field-title"><label>导演说明 / 运镜与表演</label></div><textarea class="direction" data-field="director_notes" aria-label="${esc(s.id)} 导演说明" placeholder="例如：从近景起镜，拉远后跟随人物轻步靠近；第三张只作末端构图参考。">${esc(s.director_notes)}</textarea><div class="shot-audio"><div class="voice-zone" data-drop="audio"><strong>配音音色</strong>${s.voices.map(id=>{const v=p.voices.find(v=>v.id===id);return`<span class="voice-chip">${esc(v?.character||'缺失映射')}<button data-action="remove-voice" data-voice="${id}" title="取消绑定">×</button></span>`;}).join('')}<select class="voice-picker" aria-label="添加配音音色"><option value="">＋ 配音音色</option>${p.voices.filter(v=>!s.voices.includes(v.id)).map(v=>`<option value="${v.id}">${esc(v.character)}</option>`).join('')}</select>${s.voices.length?'<button data-action="clear-voices">清空配音</button>':''}</div>${extraReferences(s)}</div><div class="shot-footer"><span>预估时长</span><input type="number" data-field="duration_seconds" min="1" max="149" step="0.001" value="${s.duration_seconds}" aria-label="预估秒数"><span>秒</span><select class="resolution" data-field="resolution_mode" aria-label="镜头类型"><option value="picture" ${s.resolution_mode==='picture'?'selected':''}>正常画面 · 1.2MP</option><option value="voice" ${s.resolution_mode==='voice'?'selected':''}>声音分镜 · 0.7MP</option></select><label>生成方式 <select data-field="generation_mode" aria-label="生成方式">${Object.entries(C.GENERATION_MODES).map(([key,label])=>'<option value="'+key+'"'+(C.generationMode(s.generation_mode)===key?' selected':'')+'>'+label+'</option>').join('')}</select></label><span class="generation-badge" data-generation-badge data-mode="${C.route(s)}" role="status">${esc(C.routeLabel(s))}</span><span class="generation-warning" data-generation-warning>${esc(C.routingWarning(s))}</span></div></section>`;}
function extraReferences(s){return ['dialogue','camera_video'].map(kind=>{const video=kind==='camera_video',arr=s[kind]||[],candidates=p.media.filter(a=>a.kind===(video?'video':'audio')&&!arr.some(x=>x.assetId===a.id));return `<details class="shot-extra"><summary>${video?'运镜参考':'对白参考'}${arr.length?' · '+arr.length:''}</summary><div class="extra-references"><button data-action="choose-extra" data-kind="${kind}">＋ 添加文件</button>${arr.map((r,i)=>{const a=p.media.find(x=>x.id===r.assetId);return a?`<div class="extra-reference"><strong>${esc(a.name)}</strong><button data-action="remove-extra" data-kind="${kind}" data-index="${i}">移除</button><${video?'video':'audio'} controls preload="metadata" data-media="${a.id}"></${video?'video':'audio'}><input data-extra-kind="${kind}" data-extra-index="${i}" data-extra-field="note" value="${esc(r.note||'')}" placeholder="${video?'参考内容：运镜 / 表演 / 深度':'人物、对应台词或使用说明'}" aria-label="${video?'视频参考说明':'对白说明'}"></div>`:`<p>素材缺失</p>`;}).join('')}<select class="extra-picker" data-kind="${kind}" aria-label="${video?'选择已有参考视频':'选择已有对白音频'}"><option value="">＋ 选择已有${video?'视频':'音频'}</option>${candidates.map(a=>`<option value="${a.id}">${esc(a.name)}</option>`).join('')}</select></div></details>`;}).join('');}
function shotLabel(s){return s.scene&&!s.id.startsWith(s.scene+'-')?s.scene+' · '+s.id:s.id;}
const outlineSelection=new Set();
let outlineProject='', outlineAnchor='', outlineSelecting=false;
function renderOutline(){
 if(outlineProject!==p.uid){outlineSelection.clear();outlineAnchor='';outlineSelecting=false;outlineProject=p.uid;}
 const available=new Set(p.shots.map(s=>s.uid));
 for(const id of outlineSelection)if(!available.has(id))outlineSelection.delete(id);
 if(!available.has(outlineAnchor))outlineAnchor='';
 $('#jump-shots').innerHTML=p.shots.map(s=>`<option value="${esc(s.uid)}" ${s.uid===active?'selected':''}>${esc(shotLabel(s))}</option>`).join('');
 const outline=$('#outline'), scrollTop=outline.scrollTop;
 outline.innerHTML=`<div class="outline-heading"><div class="outline-title"><h2>镜头目录 · ${p.shots.length}</h2><button id="outline-select" aria-pressed="false" ${p.shots.length?'':'hidden'}>多选</button></div><div class="outline-tools" hidden><button id="outline-batch">改场次 / 镜号</button><small id="outline-count" aria-live="polite"></small></div></div>`+p.shots.map(s=>`<div class="outline-row"><a href="#shot-${esc(s.uid)}" data-jump="${esc(s.uid)}" class="${active===s.uid?'active':''}">${esc(shotLabel(s))}<small>${esc(s.text.slice(0,24))}</small></a></div>`).join('');
 syncOutlineSelection();
 outline.scrollTop=scrollTop;
}
function syncOutlineSelection(){

 const count=outlineSelection.size;
 const outline=$('#outline'), toggle=$('#outline-select');
 outline.classList.toggle('is-selecting',outlineSelecting);
 for(const row of outline.querySelectorAll('[data-jump]')){
  const selected=outlineSelection.has(row.dataset.jump);
  row.classList.toggle('is-selected',selected);
  if(outlineSelecting){
   row.setAttribute('role','button');
   row.setAttribute('aria-pressed',String(selected));
   row.title='点击选中，Shift 点击连选';
  }else{
   row.removeAttribute('role');
   row.removeAttribute('aria-pressed');
   row.removeAttribute('title');
  }
 }
 toggle.setAttribute('aria-pressed',String(outlineSelecting));
 toggle.textContent=outlineSelecting?'退出':'多选';
 outline.querySelector('.outline-tools').hidden=!outlineSelecting||!count;
 $('#outline-count').textContent=count?'已选 '+count+' 镜':'';
}
$('#outline').addEventListener('click',e=>{
 const id=e.target.closest('[data-jump]')?.dataset.jump;
 if(e.target.id==='outline-batch'){openBatch(null,outlineSelection);return;}
 if(e.target.id==='outline-select'){
  outlineSelecting=!outlineSelecting;
  if(!outlineSelecting){outlineSelection.clear();outlineAnchor='';}
  syncOutlineSelection();
  return;
 }
 if(!id||!outlineSelecting)return;
 e.preventDefault();
 e.stopPropagation();
 const selecting=!outlineSelection.has(id);
 const end=p.shots.findIndex(s=>s.uid===id);
 const anchor=e.shiftKey&&outlineAnchor?p.shots.findIndex(s=>s.uid===outlineAnchor):-1;
 const start=anchor<0?end:anchor;
 for(const s of p.shots.slice(Math.min(start,end),Math.max(start,end)+1)){
  if(selecting)outlineSelection.add(s.uid);
  else outlineSelection.delete(s.uid);
 }
 if(anchor<0)outlineAnchor=id;
 syncOutlineSelection();
});
const categories={frame:'镜头画面',identity:'人物外观',prop:'道具',environment:'场景外观',handdrawn:'手绘阅读'};
function inferCategory(name){return /人物|角色|外观|立绘/.test(name)?'identity':/道具/.test(name)?'prop':/场景外观/.test(name)?'environment':/手绘/.test(name)?'handdrawn':'frame';}
function normaliseCategories(){for(const a of p.media)if(a.kind==='image'&&!a.category){a.category=inferCategory(a.name);if(a.category!=='frame')for(const s of p.shots)for(const b of s.bindings)if(b.assetId===a.id&&b.role==='frame')b.role=a.category;}}
const {isReference,orderedBindings}=C;
function imageLanes(s){return `<div class="image-lanes">${['frame','reference'].map(lane=>{const refs=s.bindings.map((b,i)=>({b,i})).filter(x=>isReference(x.b)===(lane==='reference'));return `<div class="image-lane"><div class="field-title"><label>${lane==='frame'?'镜头画面 · 首尾与运镜取景':'外观 / 道具参考'}</label>${lane==='frame'?'<small>拖动图片卡片调整图号。单图首帧，多图按用途与导演说明。</small>':''}<span class="near-tools"><button data-action="choose-image" data-lane="${lane}">＋ 添加</button><button data-action="clear-lane" data-lane="${lane}">清空</button>${lane==='reference'?'<button data-action="all-identity">一键人物外观</button>':''}</span></div><div class="bindings" data-drop="image" data-lane="${lane}">${refs.map(x=>bindingHtml(x.b,x.i,s)).join('')||`<span class="placeholder">拖入${lane==='frame'?'取景图片':'人物、道具等参考图'}，自动设置用途</span>`}</div></div>`;}).join('')}</div>`;}
function assetHtml(a){if(a.kind==='audio'){const v=p.voices.find(v=>v.assetId===a.id);return `<div class="asset audio-asset" draggable="true" data-asset="${a.id}"><input data-character="${v.id}" value="${esc(v.character)}" aria-label="配音人物名称"><audio controls preload="none" data-media="${a.id}"></audio><small>${esc(a.name)} · ${(a.duration_seconds||0).toFixed(2)}秒 · 原声完整保留</small><button data-action="insert-library" data-asset="${a.id}">加入当前镜</button></div>`;}
 return `<div class="asset" draggable="true" data-asset="${a.id}"><img draggable="false" decoding="async" data-media="${a.id}" alt="${esc(a.name)}"><div class="name" title="${esc(a.name)}">${esc(a.name)}</div><select data-category="${a.id}" aria-label="${esc(a.name)} 素材分类">${Object.entries(categories).map(([k,v])=>`<option value="${k}" ${a.category===k?'selected':''}>${v}</option>`).join('')}</select><div class="tools"><button data-action="zoom" data-asset="${a.id}">放大</button><button data-action="insert-library" data-asset="${a.id}">加入当前镜</button><button data-action="delete-asset" data-asset="${a.id}">×</button></div></div>`;
}
function renderLibrary(){normaliseCategories();const search=$('#search').value.toLowerCase(),assets=p.media.filter(a=>a.kind===tab&&(a.name+' '+p.voices.find(v=>v.assetId===a.id)?.character).toLowerCase().includes(search));const content=$('#library-content'), scrollByLane=new Map([...content.querySelectorAll('[data-library-lane]')].map(el=>[el.dataset.libraryLane,el.scrollTop]));stopHydrating(content);content.innerHTML=tab==='audio'?assets.map(assetHtml).join(''):['frame','reference'].map(lane=>{const items=assets.filter(a=>(a.category!=='frame')===(lane==='reference'));return `<section class="asset-section"><h3>${lane==='frame'?'镜头画面':'人物 / 道具参考'} <small>${items.length}张</small></h3><div class="asset-grid" data-library-lane="${lane}">${items.map(assetHtml).join('')||'<p class="placeholder">拖入文件到这里，或修改素材分类。</p>'}</div></section>`;}).join('');for(const el of content.querySelectorAll('[data-library-lane]'))el.scrollTop=scrollByLane.get(el.dataset.libraryLane)||0;resizeInputs(content);$('#storage').textContent=`${p.media.length}份原文件 · ${(p.media.reduce((n,a)=>n+a.size,0)/1048576).toFixed(1)} MB。两区独立滚动；素材分类修改一次，对应镜头引用一起更新。`;hydrate(content);}
function fieldKey(el){const section=el.closest('[data-shot]');return el.id||el.dataset.character||(section?section.dataset.shot+'/'+(el.dataset.field||('note-'+el.dataset.note)):null);}
function resizeInputs(scope=document){scope.querySelectorAll('input:not([type=file])').forEach(el=>{if(el.id==='title'||el.closest('#batch-dialog')||el.parentElement.classList.contains('resize-input'))return;const wrap=document.createElement('span');wrap.className='resize-input';if(el.id==='title')wrap.classList.add('title-resize');if(el.id==='search')wrap.classList.add('search-resize');if(el.classList.contains('scene'))wrap.classList.add('scene-resize');if(el.classList.contains('shot-id'))wrap.classList.add('id-resize');if(el.dataset.character)wrap.classList.add('character-resize');el.replaceWith(wrap);wrap.append(el);const key=fieldKey(el);if(p.heights?.[key])wrap.style.height=p.heights[key]+'px';});}
function sizeTextareas(fields) {
 const elements = Array.from(fields);
 for (const el of elements) el.style.height = 'auto';
 const heights = elements.map(el => Math.max(
  Number(el.dataset.manualHeight) || p.heights?.[fieldKey(el)] || 0,
  el.classList.contains('original') ? 100 : el.dataset.note !== undefined ? 48 : 86,
  el.scrollHeight + 2
 ));
 elements.forEach((el, index) => { el.style.height = heights[index] + 'px'; });
}
function render(){normaliseCategories();for(const s of p.shots)s.bindings=orderedBindings(s.bindings);$('#title').value=p.title;$('#source').value=p.sourceText;const manuscript=$('#manuscript');const expanded=new Set([...manuscript.querySelectorAll('.shot-extra[open]')].map(el=>el.closest('[data-shot]').dataset.shot+':'+el.querySelector('.extra-picker').dataset.kind));stopHydrating(manuscript);manuscript.innerHTML=p.shots.map(renderShot).join('')||'<div class="empty-project">从导入 Word 开始，或粘贴原文后划分镜头。<br>同一镜的原文、图片、运镜和声音会按顺序排在一起。</div>';for(const el of manuscript.querySelectorAll('.shot-extra'))el.open=expanded.has(el.closest('[data-shot]').dataset.shot+':'+el.querySelector('.extra-picker').dataset.kind);renderOutline();renderLibrary();hydrate(manuscript);resizeInputs();sizeTextareas(manuscript.querySelectorAll('.original,.direction,.binding textarea'));$('#undo').disabled=!history.length;}
function laneRole(a,lane){return lane==='frame'?'frame':lane==='reference'?(a.category&&a.category!=='frame'?a.category:'identity'):(a.category||inferCategory(a.name));}
function bind(s,a,lane){if(a.kind==='video'){(s.camera_video||=[]).push({assetId:a.id,note:''});return;}if(a.kind==='audio'){const v=p.voices.find(v=>v.assetId===a.id);if(v&&!s.voices.includes(v.id))s.voices.push(v.id);}else{const existing=s.bindings.find(b=>b.assetId===a.id);if(existing){if(lane)existing.role=laneRole(a,lane);}else s.bindings.push({assetId:a.id,role:laneRole(a,lane),note:''});}}
function refreshImageUpload(target) {
 if(target) target.bindings=orderedBindings(target.bindings);
 const card = target && document.getElementById('shot-' + target.uid);
 if (card) {
  const original = card.querySelector('.original');
  const top = original.getBoundingClientRect().top;
  const visible = top < window.innerHeight && card.getBoundingClientRect().bottom > 0;
  const lanes = card.querySelector('.image-lanes');
  for (const zone of lanes.querySelectorAll('.bindings')) {
   const refs = target.bindings.map((binding, index) => ({binding, index}))
    .filter(({binding}) => isReference(binding) === (zone.dataset.lane === 'reference'));
   stopHydrating(zone);
   zone.innerHTML = refs.map(({binding, index}) => bindingHtml(binding, index, target)).join('')
    || (zone.dataset.lane === 'reference' ? '<span class="placeholder">拖入人物、道具等参考图，自动设置用途</span>'
     : '<span class="placeholder">拖入取景图片，自动设置用途</span>');
  }
  sizeTextareas(lanes.querySelectorAll('.binding textarea'));
  hydrate(lanes);
  if (visible) window.scrollBy({top: original.getBoundingClientRect().top - top, behavior: 'instant'});
 }
 renderLibrary();
}
async function ingest(files, target, lane, libraryLane) {
 if (busy || !files.length) return;
 busy = true;
 checkpoint();
 let needsFullRender = false;
 const refresh = () => needsFullRender ? render() : refreshImageUpload(target);
 try {
  status('正在存入原文件并制作轻量缩略图…');
  for (const file of files) {
   const asset = await addMedia(file, file.name);
   needsFullRender ||= asset.kind !== 'image';
   if (target) bind(target, asset, lane);
   if (libraryLane && asset.kind === 'image') asset.category = laneRole(asset, libraryLane);
  }
  refresh();
  await save();
  status('素材已保存在本机。重复文件共用原图，音频完整保留。');
 } catch (error) {
  status(error.message, true);
  refresh();
  schedule();
 } finally { busy = false; }
}
async function preview(id){const a=p.media.find(a=>a.id===id);$('#preview-image').src=await mediaUrl(id,true);$('#preview-name').textContent=a.name+` · ${a.width} × ${a.height}`;$('#lightbox').showModal();}
let chosen=null,chosenLane=null;
document.addEventListener('focusin',e=>{const el=e.target.closest('[data-shot]');if(el){active=el.dataset.shot;renderOutline();}typing=false;});
document.addEventListener('input',e=>{const el=e.target,s=p.shots.find(s=>s.uid===el.closest('[data-shot]')?.dataset.shot);if(el.matches('[data-field],[data-note],[data-character],[data-extra-field],#title,#source')){if(!typing){checkpoint();typing=true;}if(el.dataset.extraField&&s)s[el.dataset.extraKind][+el.dataset.extraIndex][el.dataset.extraField]=el.value;else if(el.dataset.field&&s)s[el.dataset.field]=el.type==='number'?Number(el.value):el.value;else if(el.dataset.note&&s)s.bindings[+el.dataset.note].note=el.value;else if(el.dataset.character)p.voices.find(v=>v.id===el.dataset.character).character=el.value;else if(el.id==='title')p.title=el.value;else if(el.id==='source')p.sourceText=el.value;schedule();if(s&&['duration_seconds','generation_mode'].includes(el.dataset.field)){const card=el.closest('[data-shot]'),badge=card.querySelector('[data-generation-badge]');badge.textContent=C.routeLabel(s);badge.dataset.mode=C.route(s);card.querySelector('[data-generation-warning]').textContent=C.routingWarning(s);}if(['id','scene','text'].includes(el.dataset.field))renderOutline();}if(el.id==='search')renderLibrary();});
document.addEventListener('change',e=>{const el=e.target,s=p.shots.find(s=>s.uid===el.closest('[data-shot]')?.dataset.shot);if(el.dataset.category)change(()=>{const a=p.media.find(a=>a.id===el.dataset.category);a.category=el.value;for(const mirror of p.shots)for(const b of mirror.bindings)if(b.assetId===a.id)b.role=a.category;});if(el.dataset.role&&s)change(()=>s.bindings[+el.dataset.role].role=el.value);if(el.matches('.voice-picker')&&el.value)change(()=>s.voices.push(el.value));if(el.matches('.extra-picker')&&el.value)change(()=>{(s[el.dataset.kind]||= []).push({assetId:el.value,note:''});});});
document.addEventListener('click',async e=>{const b=e.target.closest('button,[data-jump]');if(!b)return;const s=p.shots.find(s=>s.uid===b.closest('[data-shot]')?.dataset.shot),a=b.dataset.action;try{if(b.dataset.jump){e.preventDefault();focusShot(b.dataset.jump);return;}if(a==='batch-from')return openBatch(s);if(a==='choose-extra'){chosen=s;chosenLane=b.dataset.kind;const input=$('#extra-files');input.accept=chosenLane==='dialogue'?'audio/*,.mp3,.wav,.m4a,.ogg,.flac':'video/*,.mp4,.mov,.webm,.m4v';input.click();return;}if(a==='zoom')return await preview(b.dataset.asset);if(a==='choose-image'){chosen=s;chosenLane=b.dataset.lane;$('#media-files').click();return;}if(a==='insert-library'){if(!shot())addShot();change(()=>bind(shot(),p.media.find(a=>a.id===b.dataset.asset)));return;}if(a==='delete-asset'){const id=b.dataset.asset;if(p.shots.some(s=>s.bindings.some(b=>b.assetId===id)||(s.dialogue||[]).some(r=>r.assetId===id)||(s.camera_video||[]).some(r=>r.assetId===id)||s.voices.some(v=>p.voices.find(x=>x.id===v)?.assetId===id))){status('这份素材仍被镜头引用。请先移除镜头引用，再从库中移出。',true);return;}change(()=>{p.media=p.media.filter(a=>a.id!==id);p.voices=p.voices.filter(v=>v.assetId!==id);});return;}if(!s)return;if(a==='add')return addShot(s.uid);if(a==='split'){const t=b.closest('[data-shot]').querySelector('.original'),pos=t.selectionStart;if(pos<1||pos>=s.text.length)return status('先把光标放到原文中需要分开的地方。');change(()=>{const n=newShot(s.text.slice(pos));n.scene=s.scene;n.bindings=structuredClone(s.bindings);n.voices=[...s.voices];s.text=s.text.slice(0,pos);p.shots.splice(p.shots.indexOf(s)+1,0,n);});return;}if(a)change(()=>{if(a==='delete')p.shots=p.shots.filter(x=>x!==s);if(a==='copy'){const n=structuredClone(s);n.uid=uid();n.id=C.uniqueName(p.shots);p.shots.splice(p.shots.indexOf(s)+1,0,n);}if(a==='up'||a==='down'){const i=p.shots.indexOf(s),j=i+(a==='up'?-1:1);if(j>=0&&j<p.shots.length)[p.shots[i],p.shots[j]]=[p.shots[j],p.shots[i]];}if(a==='clear-lane')s.bindings=s.bindings.filter(binding=>isReference(binding)!==(b.dataset.lane==='reference'));if(a==='all-identity')for(const binding of s.bindings){const asset=p.media.find(a=>a.id===binding.assetId);if(binding.role!=='handdrawn'&&(asset?.category==='identity'||inferCategory(asset?.name||'')==='identity'))binding.role='identity';}if(a==='remove-extra')s[b.dataset.kind].splice(+b.dataset.index,1);if(a==='clear-images')s.bindings=[];if(a==='clear-voices')s.voices=[];if(a==='remove-image')s.bindings.splice(+b.dataset.index,1);if(a==='remove-voice')s.voices=s.voices.filter(v=>v!==b.dataset.voice);});}catch(e){status(e.message,true);}});
let pendingDrag=null;document.addEventListener('dragend',()=>{pendingDrag=null;});
document.addEventListener('dragstart',e=>{const card=e.target.closest('[data-binding]'),handle=e.target.closest('.handle'),asset=e.target.closest('.asset');if(!card&&!handle&&!asset)return;const payload=card?{type:'binding',shot:card.closest('[data-shot]').dataset.shot,index:+card.dataset.binding}:handle?{type:'shot',shot:handle.closest('[data-shot]').dataset.shot}:{type:'asset',asset:asset.dataset.asset};pendingDrag=payload;e.dataTransfer.setData('application/x-manuscript',JSON.stringify(payload));e.dataTransfer.setData('text/plain',JSON.stringify(payload));status('拖动到目标镜头或参考图位置后松开。');e.dataTransfer.effectAllowed='copyMove';});
document.addEventListener('dragover',e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();e.dataTransfer.dropEffect='copy';return;}if(e.target.closest('[data-shot],#library-drop,#library-content')){e.preventDefault();e.dataTransfer.dropEffect=pendingDrag?.shot===e.target.closest('[data-shot]')?.dataset.shot&&pendingDrag?'move':'copy';}});
document.addEventListener('drop',async e=>{
 const files=[...e.dataTransfer.files];
 const documents=files.filter(file=>documentExtension.test(file.name));
 if(files.length)e.preventDefault();
 if(documents.length||files.length&&e.target.closest('#import')){
  if(documents.length!==1||files.length!==1){
   status(documents.length?'请一次拖入一个文档或项目包。':'支持拖入 ZIP、DOCX、TXT 或 MD 文件。',true);
   return;
  }
  return importDocument(documents[0]);
 }
 const section=e.target.closest('[data-shot]'),s=p.shots.find(s=>s.uid===section?.dataset.shot);if(!section&&!e.target.closest('#library-drop,#library-content'))return;e.preventDefault();const lane=e.target.closest('[data-lane]')?.dataset.lane,libraryLane=e.target.closest('[data-library-lane]')?.dataset.libraryLane;if(e.dataTransfer.files.length){return ingest([...e.dataTransfer.files],s,lane,libraryLane);}const text=e.dataTransfer.getData('application/x-manuscript');if(!text&&!pendingDrag)return;const x=text?JSON.parse(text):pendingDrag;if(libraryLane&&x.type==='asset'){change(()=>{const a=p.media.find(a=>a.id===x.asset);if(a.kind==='image'){a.category=laneRole(a,libraryLane);for(const mirror of p.shots)for(const binding of mirror.bindings)if(binding.assetId===a.id)binding.role=a.category;}});status('已调整素材分类和相关镜头用途，可撤销。');return;}if(!s)return;change(()=>{if(x.type==='shot'){const from=p.shots.find(a=>a.uid===x.shot);p.shots=C.move(p.shots,from,s);}if(x.type==='asset')bind(s,p.media.find(a=>a.id===x.asset),lane);if(x.type==='binding'){const from=p.shots.find(a=>a.uid===x.shot),binding=from.bindings[x.index],target=e.target.closest('[data-binding]');if(lane&&from===s){const a=p.media.find(a=>a.id===binding.assetId);if(isReference(binding)!==(lane==='reference'))binding.role=laneRole(a,lane);}if(from===s&&target){const i=+target.dataset.binding;s.bindings=C.move(s.bindings,binding,s.bindings[i]);}else if(from!==s&&!s.bindings.some(b=>b.assetId===binding.assetId))s.bindings.push({...structuredClone(binding),role:lane?laneRole(p.media.find(a=>a.id===binding.assetId),lane):binding.role});}});status('已调整镜头或参考顺序，可撤销。');});
$('#outline').addEventListener('keydown',e=>{
 if(e.key===' '&&outlineSelecting&&e.target.matches('[data-jump]')){
  e.preventDefault();
  e.target.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,shiftKey:e.shiftKey}));
 }
});
const batchForm=$('#batch-form');
let batchSelection=null;
function openBatch(from,selected){
 if(!p.shots.length){status('先添加镜头，再批量编号。');return;}
 batchForm.reset();
 batchSelection=selected?new Set(selected):null;
 $('#batch-selection').hidden=!batchSelection;
 $('#batch-selection').textContent=batchSelection?'按镜头目录顺序修改已勾选的 '+batchSelection.size+' 镜。':'';
 for(const label of batchForm.querySelectorAll('[data-batch-range]'))label.hidden=Boolean(batchSelection);
 const first=from?p.shots.indexOf(from):0;
 const options=p.shots.map((s,i)=>'<option value="'+i+'">'+(i+1)+' · '+esc(shotLabel(s))+' · '+esc(s.text.slice(0,18))+'</option>').join('');
 $('#batch-first').innerHTML=$('#batch-last').innerHTML=options;
 $('#batch-first').value=first;
 $('#batch-last').value=p.shots.length-1;
 if(from){
  $('#batch-scene').value=from.scene;
  const suffix=from.id.match(/\d+$/)?.[0];
  if(suffix){
   $('#batch-start').value=Number(suffix)||1;
   $('#batch-width').value=Math.min(6,suffix.length);
  }
  $('#batch-prefix').checked=Boolean(from.scene&&from.id.startsWith(from.scene+'-'));
 }
 updateBatchPreview();
 $('#batch-dialog').showModal();
}
function updateBatchPreview(){
 const renumber=$('#batch-renumber').checked;
 for(const selector of ['#batch-start','#batch-width','#batch-prefix'])$(selector).disabled=!renumber;
 const preview=$('#batch-preview'), message=$('#batch-status'), apply=$('#batch-apply');
 preview.replaceChildren();
 apply.disabled=true;
 try{
  const plan=C.batchShotNumbers(p.shots,{
   first:Number($('#batch-first').value),last:Number($('#batch-last').value),selected:batchSelection,
   scene:$('#batch-scene').value,renumber,start:$('#batch-start').valueAsNumber,
   width:$('#batch-width').valueAsNumber,prefixScene:$('#batch-prefix').checked,
  });
  const changes=plan.filter(row=>row.oldId!==row.id||row.oldScene!==row.scene);
  message.textContent='选中 '+plan.length+' 镜，将修改 '+changes.length+' 镜';
  for(const row of changes){
   const item=document.createElement('li');
   item.textContent=shotLabel({scene:row.oldScene,id:row.oldId})+' → '+shotLabel(row);
   preview.append(item);
  }
  apply.disabled=!changes.length;
  return changes;
 }catch(error){message.textContent=error.message;return [];}
}
$('#batch-number').onclick=()=>openBatch(null,outlineSelection.size?outlineSelection:null);
$('#batch-cancel').onclick=()=>$('#batch-dialog').close();
batchForm.oninput=updateBatchPreview;
batchForm.onsubmit=e=>{
 e.preventDefault();
 const plan=updateBatchPreview();
 if(!plan.length)return;
 const changes=new Map(plan.map(row=>[row.uid,row]));
 $('#batch-dialog').close();
 const shotTop=shot()&&$('#shot-'+shot().uid)?.getBoundingClientRect().top;
 change(()=>{
  for(const s of p.shots){
   const row=changes.get(s.uid);
   if(row){s.scene=row.scene;s.id=row.id;}
  }
 });
 if(Number.isFinite(shotTop))window.scrollBy(0,$('#shot-'+shot().uid).getBoundingClientRect().top-shotTop);
 status('已批量修改 '+plan.length+' 镜，可撤销。');
};
$('#undo').onclick=()=>{if(!history.length)return;p=JSON.parse(history.pop());typing=false;render();schedule();status('已撤销。原文件仍保存在本机。');};
$('#jump-shots').onchange=e=>focusShot(e.target.value);function navigate(offset){const i=p.shots.indexOf(shot()),next=p.shots[i+offset];if(next)focusShot(next.uid);}$('#previous-shot').onclick=()=>navigate(-1);$('#next-shot').onclick=()=>navigate(1);
$('#add-shot').onclick=$('#add-last').onclick=()=>addShot();$('#source-toggle').onclick=()=>{$('#source-panel').hidden=!$('#source-panel').hidden;};$('#source-close').onclick=()=>{$('#source-panel').hidden=true;};$('#library-toggle').onclick=()=>document.querySelector('main').classList.toggle('library-hidden');$('#library-close').onclick=()=>document.querySelector('main').classList.add('library-hidden');if(innerWidth<800)document.querySelector('main').classList.add('library-hidden');let compact=innerWidth<800;window.addEventListener('resize',()=>{const now=innerWidth<800;if(now&&!compact)document.querySelector('main').classList.add('library-hidden');compact=now;});
$('#clear-library').onclick=()=>{change(()=>{p.media=[];p.voices=[];for(const s of p.shots){s.bindings=[];s.voices=[];s.dialogue=[];s.camera_video=[];}});status('已清空本稿素材及镜头引用。可撤销，硬盘原文件保留。');};
$('#extra-files').onchange=async e=>{const files=[...e.target.files],target=chosen,kind=chosenLane;try{checkpoint();for(const f of files){if(f.size>256*1048576)throw Error('单个素材不能超过256 MB');const expected=kind==='dialogue'?/^(audio\/)|\.(mp3|wav|m4a|ogg|flac)$/i:/^(video\/)|\.(mp4|mov|webm|m4v)$/i;if(!expected.test(f.type+' '+f.name))throw Error('文件类型不匹配');const a=await addMedia(f,f.name);if(!(target[kind]||=[]).some(r=>r.assetId===a.id))target[kind].push({assetId:a.id,note:''});}render();await save();status('参考素材已保存。');}catch(err){status(err.message,true);render();schedule();}finally{e.target.value='';chosen=null;chosenLane=null;}};
$('#upload').onclick=$('#library-drop').onclick=()=>{chosen=null;chosenLane=null;$('#media-files').click();};$('#media-files').onchange=async e=>{await ingest([...e.target.files],chosen,chosenLane);e.target.value='';chosen=null;};
document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>{tab=b.dataset.tab;document.querySelectorAll('[data-tab]').forEach(b=>b.classList.toggle('active',b.dataset.tab===tab));renderLibrary();});
async function splitSource(){
 const text=$('#source').value;if(!C.hasShotHeaders(text)){status('没有识别到镜号。可使用“镜号07-005”单独一行，或选中文字建镜。');return false;}
 const parsed=C.parseScript(text),ids=parsed.map(s=>s.id);
 if(new Set(ids).size!==ids.length){status('镜号有重复，请先修改重复镜号后再拆分。',true);return false;}
 await preservePrevious();
 change(()=>{const existing=new Map(p.shots.map(s=>[s.id,s]));p.sourceText=text;p.shots=parsed.map(x=>{const previous=existing.get(x.id);return previous?{...previous,text:x.text}:newShot(x.text,x.id);});active=p.shots[0]?.uid||'';});
 $('#source-panel').hidden=true;if(active)focusShot(active);status(`已按镜号拆成 ${parsed.length} 个分镜格。同镜号的图片与声音绑定已保留，镜头按原文顺序排列；可撤销。`);return true;
}
$('#split-source').onclick=()=>splitSource().catch(e=>status(e.message,true));
$('#source').addEventListener('paste',()=>{setTimeout(()=>{if(C.hasShotHeaders($('#source').value))splitSource().catch(e=>status(e.message,true));},0);});
$('#selection-shot').onclick=()=>{const t=$('#source'),text=t.value.slice(t.selectionStart,t.selectionEnd);if(!text.trim())return status('先在原始文章里选中这一镜的段落。');addShot(null,text);};
$('#new-project').onclick=async()=>{await preservePrevious();change(()=>{p=blank();active='';});status('已新建空白稿。可撤销，或从保存的项目包恢复。');};
$('#restore-previous').onclick=async()=>{try{const old=db&&await request(db.transaction('projects').objectStore('projects').get('previous'));if(!old)return status('还没有替换前稿件。');change(()=>{p=old;});status('已恢复导入或新建之前的稿件。');}catch(e){status(e.message,true);}};
$('#import-text').onclick=()=>$('#paste-dialog').showModal();$('#paste-close').onclick=()=>$('#paste-dialog').close();
function importText(text){change(()=>{p.sourceText=text;const parsed=C.parseScript(text);if(C.hasShotHeaders(text)){p.shots=parsed.map(x=>newShot(x.text,x.id));$('#source-panel').hidden=true;}else $('#source-panel').hidden=false;});status('原文已导入。可选段建立镜头。');}
$('#paste-apply').onclick=()=>{importText($('#paste-text').value);$('#paste-dialog').close();};$('#preview-close').onclick=()=>{$('#lightbox').close();$('#preview-image').removeAttribute('src');};$('#issues-close').onclick=()=>$('#export-dialog').close();
const imageExt=a=>(a.name.match(/\.(png|jpe?g|webp|gif)$/i)||[])[1]?.toLowerCase()||({ 'image/png':'png','image/jpeg':'jpg','image/webp':'webp'}[a.mime]||'png');
const pathFor=a=>(a.kind==='image'?'images/':a.kind==='video'?'video/':'audio/')+a.id+'.'+(a.kind==='image'?imageExt(a):(a.name.match(/\.([a-z0-9]+)$/i)||[])[1]||'mp3');
function buildManifest(kind){const generationIds=new Set(p.shots.flatMap(s=>s.bindings.filter(b=>b.role!=='handdrawn').map(b=>b.assetId)));return{format:'shot-image-reference',version:1,kind, title:p.title,source_text:p.sourceText,created_at:new Date().toISOString(),editor:'storyboard-manuscript',binding_policy:{handdrawn:'reading-only',rendered:'model-reference',image_order_is_not_frame_role:true,automatic_framing:'single-frame-reference-is-start; multiple-use-explicit-roles-and-direction',framing_policy:'preserve-reference-composition-unless-partial-framing-explicitly-specified',audio:'original-full-length',picture_mp:1.2,voice_mp:.7},assets:p.media.filter(a=>a.kind==='image').map(a=>({id:a.id,sha256:a.id,path:pathFor(a),original_name:a.name,mime:a.mime,width:a.width,height:a.height,size_bytes:a.size,model_reference:generationIds.has(a.id)})),reference_media:p.media.filter(a=>a.kind==='video'||a.kind==='audio').map(a=>({id:a.id,sha256:a.id,path:pathFor(a),original_name:a.name,mime:a.mime,kind:a.kind,duration_seconds:a.duration_seconds,size_bytes:a.size})),voices:p.voices.filter(v=>p.shots.some(s=>s.voices.includes(v.id))||!p.shots.some(s=>(s.dialogue||[]).some(r=>r.assetId===v.assetId))).map(v=>{const a=p.media.find(a=>a.id===v.assetId);return{id:v.id,character:v.character,sha256:a.id,path:pathFor(a),original_name:a.name,mime:a.mime,duration_seconds:a.duration_seconds,size_bytes:a.size};}),shots:p.shots.map(s=>({uid:s.uid,id:s.id,scene:s.scene,text:s.text,original_text:s.text,director_notes:s.director_notes,images:orderedBindings(s.bindings).filter(b=>b.role!=='handdrawn').map(b=>b.assetId),image_roles:orderedBindings(s.bindings).filter(b=>b.role!=='handdrawn').map(b=>({asset_id:b.assetId,role:C.effectiveRole(s,b),editor_role:b.role,note:b.note})),review_images:s.bindings.filter(b=>b.role==='handdrawn').map(b=>b.assetId),ordered_references:orderedBindings(s.bindings),dialogue:(s.dialogue||[]).map(r=>({asset_id:r.assetId,note:r.note||''})),camera_video:(s.camera_video||[]).map(r=>({asset_id:r.assetId,note:r.note||''})),voices:s.voices,speaker_bindings:s.voices.map(id=>{const v=p.voices.find(v=>v.id===id);return{voice_id:id,character:v.character};}),duration_seconds:s.duration_seconds,generation_mode:C.generationMode(s.generation_mode),resolution_mode:s.resolution_mode,confirmed:kind==='confirmed',confirmedAt:kind==='confirmed'?new Date().toISOString():null})),groups:[]};}
function reviewHtml(manifest){return`<!doctype html><meta charset="utf-8"><title>${esc(p.title)}</title><style>body{font:16px/1.8 system-ui;margin:30px auto;max-width:1000px;padding:20px;background:#fafafa}section{background:white;padding:24px;border:1px solid #ddd;margin:20px 0;break-inside:avoid}figure{display:inline-block;vertical-align:top;margin:8px;max-width:240px}img{max-width:240px;max-height:180px}pre{white-space:pre-wrap;font:inherit}figcaption{font-size:12px}audio{width:270px}</style><h1>${esc(p.title)}</h1><p>原文、参考图、导演说明与人物音频按镜头顺序排列。自动用途的单张生成参考图按首帧记录；多张图按明确用途和导演说明判断，默认保持构图。仅取景选项不设首帧；最终节点是否应用帧引导仍需核验。</p>${p.shots.map(s=>`<section><h2>${esc(s.scene)} ${esc(s.id)}</h2><pre>${esc(s.text)}</pre>${s.bindings.map(b=>{const a=p.media.find(a=>a.id===b.assetId);return`<figure><img loading="eager" src="${pathFor(a)}"><figcaption>${esc(a.name)} · ${C.ROLES[b.role]}<br>${esc(b.note)}</figcaption></figure>`;}).join('')}<h3>导演说明</h3><pre>${esc(s.director_notes)}</pre>${s.voices.map(id=>{const v=p.voices.find(v=>v.id===id),a=p.media.find(a=>a.id===v.assetId);return`<p>${esc(v.character)} · 完整原声</p><audio controls preload="none" src="${pathFor(a)}"></audio>`;}).join('')}${['dialogue','camera_video'].map(k=>(s[k]||[]).map(r=>{const a=p.media.find(x=>x.id===r.assetId);if(!a)return '';const tag=k==='dialogue'?'audio':'video';return `<p>${k==='dialogue'?'已录对白':'运镜参考视频'}：${esc(a.name)} · ${esc(r.note||'')}</p><${tag} controls preload="none" src="${pathFor(a)}"></${tag}>`;}).join('')).join('')}<p>${s.duration_seconds}秒 · ${esc(C.routeLabel(s))} · ${s.resolution_mode==='voice'?'声音分镜0.7MP':'正常画面1.2MP'}</p></section>`).join('')}`;}
async function exportProject(confirmed){if(busy)return;const errors=C.issues(p);if(confirmed&&!p.shots.length)errors.push({message:'还没有镜头'});if(confirmed)for(const v of p.voices)if(!v.character.trim())errors.push({message:'人物音频名称为空'});if(confirmed&&errors.length){$('#export-issues').innerHTML=errors.map(e=>`<li>${esc(p.shots.find(s=>s.uid===e.uid)?.id||'项目')}：${esc(e.message)}</li>`).join('');$('#export-dialog').showModal();return;}busy=true;try{await save();status('正在打包原图与完整音频，所有素材仅在本机处理…');const zip=new JSZip(),manifest=buildManifest(confirmed?'confirmed':'draft'),json=JSON.stringify(manifest,null,2);zip.file('manifest.json',json);zip.file('manifest.sha256',await digest(new Blob([json]))+'  manifest.json\n');zip.file('project.json',JSON.stringify(p,null,2));zip.file('source.txt',p.sourceText);zip.file('review.html',reviewHtml(manifest));zip.file('README.txt','这是连续文章式分镜稿。先用000-director-check检查原文及导演说明，再用aaa-h3-film-director生成提示词，最后用h3shotqueue-director-pipeline生成H3导入包。\n严格保留镜号、动作、图片顺序、image_roles及speaker_bindings。自动用途的单张生成参考图按首帧记录；多张图按明确用途和导演说明判断，默认保持构图；只有明确说明局部起景才改变起始取景范围。实际帧引导必须由下游节点启用并验证。dialogue为已录制的对白音频，camera_video为运镜参考视频，素材在reference_media中；不可当作音色参考或声称下游模型一定支持，须按实际模型和节点能力接入。生成最终 shots.json 时逐镜原样复制 duration_seconds 和 generation_mode（auto/long/single）；一镜到底分段和单段直出交给新版 H3 长镜队列识别。手绘图review_images只供理解，已关联的成品图片为模型参考。多图时不要仅凭第一张自动视为首帧。音频完整使用，超过15秒不自动截取。正常画面1.2MP，声音分镜0.7MP。\n本文件是导演交接资料，不是H3最终导入包。项目.json用于编辑器恢复，review.html解压后可顺序浏览。');for(const a of p.media)zip.file(pathFor(a),(await data(a.id)).blob);const blob=await zip.generateAsync({type:'blob',compression:'STORE'},m=>{$('#save-state').textContent='打包 '+Math.round(m.percent)+'%';});const link=document.createElement('a'),url=URL.createObjectURL(blob);link.href=url;link.download=p.title.replace(/[\\/:*?"<>|]/g,'_')+(confirmed?'_导演交接包.zip':'_分镜项目.zip');link.click();setTimeout(()=>URL.revokeObjectURL(url),15000);status(confirmed?'导演交接包已导出。把这个ZIP发给助手即可按三步流程处理。':'项目包已导出，包含原文件，可在本机重新导入继续编辑。');$('#save-state').textContent='已自动保存到本机';}catch(e){status('打包失败：'+e.message,true);}finally{busy=false;}}
$('#backup').onclick=()=>{$('#export-menu').close();exportProject(false);};$('#export').onclick=()=>{$('#export-menu').close();exportProject(true);};$('#export-menu-open').onclick=()=>$('#export-menu').showModal();$('#export-menu-close').onclick=()=>$('#export-menu').close();$('#save-now').onclick=()=>save(true).then(()=>status('已立即保存到本机缓存及项目文件，可在项目存储栏重新打开。')).catch(e=>status(e.message,true));$('#projects-toggle').onclick=async()=>{$('#projects-panel').hidden=!$('#projects-panel').hidden;if(!$('#projects-panel').hidden){await save();await renderProjects();$('#projects-panel').scrollIntoView({block:'start',behavior:'instant'});}};$('#projects-close').onclick=()=>$('#projects-panel').hidden=true;$('#save-copy').onclick=async()=>{await save();p=structuredClone(p);p.uid=uid();p.title+=' · 副本';render();await save();};document.addEventListener('click',e=>{const button=e.target.closest('[data-open-project]');if(button)openStored(button.dataset.openProject).catch(e=>status(e.message,true));});$('#library-expand').onclick=()=>document.querySelector('main').classList.toggle('library-wide');
async function importZip(file){const zip=await JSZip.loadAsync(file);for(const name of Object.keys(zip.files))C.safePath(name.replace(/\/$/,''));const raw=await zip.file('manifest.json')?.async('string');if(!raw)throw Error('项目包缺少manifest.json');const m=JSON.parse(raw);if(m.format!=='shot-image-reference'||m.version!==1)throw Error('不支持的项目包格式');const checksum=await zip.file('manifest.sha256')?.async('string');if(checksum&&checksum.trim().split(/\s/)[0]!==await digest(new Blob([raw])))throw Error('清单校验失败');let next=blank();const projectFile=zip.file('project.json');if(projectFile)next=JSON.parse(await projectFile.async('string'));else{next.title=m.title||file.name.replace(/\.zip$/,'');next.sourceText=m.source_text||'';next.shots=m.shots.map(s=>({...newShot(s.original_text||s.text,s.id),uid:s.uid||uid(),scene:s.scene||'',director_notes:s.director_notes||'',bindings:s.ordered_references||[...s.images.map(id=>({assetId:id,role:s.image_roles?.find(r=>r.asset_id===id)?.role||'frame',note:s.image_roles?.find(r=>r.asset_id===id)?.note||''})),...(s.review_images||[]).map(id=>({assetId:id,role:'handdrawn',note:''}))],voices:s.voices||[],dialogue:(s.dialogue||[]).map(r=>({assetId:r.asset_id,note:r.note||''})),camera_video:(s.camera_video||[]).map(r=>({assetId:r.asset_id,note:r.note||''})),duration_seconds:s.duration_seconds||8,generation_mode:C.generationMode(s.generation_mode),resolution_mode:s.resolution_mode||'picture'}));}
const previous=p;p=blank();try{let total=0;for(const entry of [...(m.assets||[]),...(m.voices||[]),...(m.reference_media||[])]){if(p.media.some(a=>a.id===entry.sha256))continue;const f=zip.file(C.safePath(entry.path));if(!f)throw Error('素材缺失：'+entry.path);if(entry.size_bytes>768*1048576||total+entry.size_bytes>768*1048576)throw Error('项目包过大，请分场导入');const bytes=await f.async('uint8array');total+=bytes.length;if(total>768*1048576)throw Error('项目包超过768MB');const blob=new Blob([bytes],{type:entry.mime});if(entry.sha256!==await digest(blob))throw Error('素材校验失败：'+entry.original_name);await addMedia(blob,entry.original_name);}if(!projectFile){next.media=p.media;next.voices=(m.voices||[]).map(v=>({id:v.id,character:v.character,assetId:v.sha256}));}else{for(const a of next.media)if(!p.media.some(b=>b.id===a.id))throw Error('项目元数据引用缺失原文件');}p=previous;await preservePrevious();checkpoint();p=next;active=p.shots[0]?.uid||'';render();await save();status('项目已恢复；原图、音频与参考用途均已保留。');}catch(e){p=previous;throw e;}}
async function importDocx(file){const zip=await JSZip.loadAsync(file),xml=await zip.file('word/document.xml')?.async('string'),rels=await zip.file('word/_rels/document.xml.rels')?.async('string');if(!xml||!rels)throw Error('这个Word文档没有可读取的正文');const parser=new DOMParser(),doc=parser.parseFromString(xml,'application/xml'),relationships=parser.parseFromString(rels,'application/xml'),map=new Map([...relationships.getElementsByTagName('Relationship')].filter(r=>r.getAttribute('TargetMode')!=='External').map(r=>[r.getAttribute('Id'),r.getAttribute('Target')]));const previous=p,staged=blank();staged.title=file.name.replace(/\.docx$/i,'');p=staged;let current=null,all=[];
try{for(const para of doc.getElementsByTagName('w:p')){const text=[...para.getElementsByTagName('w:t')].map(t=>t.textContent).join('');all.push(text);const matches=[...text.matchAll(/(?:镜号|镜头|分镜|镜)\s*[:：]?\s*([0-9]+(?:[-－][0-9]+)*)/g)];if(matches.length){let cursor=0;for(const m of matches){if(current&&m.index>cursor)current.text+=(current.text?'\n':'')+text.slice(cursor,m.index);current=newShot('',m[1].replaceAll('－','-'));p.shots.push(current);cursor=m.index+m[0].length;}current.text+=text.slice(cursor).replace(/^\s*[:：]/,'');}else if(current&&text)current.text+=(current.text?'\n':'')+text;for(const blip of para.getElementsByTagName('a:blip')){const target=map.get(blip.getAttribute('r:embed'));if(!target||!current)continue;const path=target.startsWith('/')?target.slice(1):'word/'+target.replace(/^\.\//,'');C.safePath(path);const f=zip.file(path);if(!f)continue;const name=path.split('/').pop(),ext=name.split('.').pop().toLowerCase(),mime=({png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',gif:'image/gif'})[ext];if(!mime)continue;const a=await addMedia(new Blob([await f.async('uint8array')],{type:mime}),name);bind(current,a);}}p.sourceText=all.join('\n');if(!p.shots.length)p.shots=[newShot(p.sourceText)];const next=p;p=previous;await preservePrevious();checkpoint();p=next;active=p.shots[0].uid;render();await save();status(`Word已迁移：${p.shots.length}镜，${p.media.length}份独立图片。请为图片标注具体用途，并添加目录中的人物音频。`);}catch(e){p=previous;throw e;}}
const documentExtension=/\.(zip|docx|txt|md)$/i;
async function importDocument(file){
 if(!file)return;
 if(busy){status('正在处理文件，请稍后再导入。',true);return;}
 if(!documentExtension.test(file.name)){status('支持 ZIP、DOCX、TXT 或 MD 文件。',true);return;}
 busy=true;
 try{
  status('正在读取本机文件…');
  if(/\.docx$/i.test(file.name))await importDocx(file);
  else if(/\.zip$/i.test(file.name))await importZip(file);
  else importText(await file.text());
 }catch(e){status('导入失败：'+e.message,true);render();}
 finally{busy=false;}
}
$('#import').onclick=()=>$('#document-file').click();
$('#document-file').onchange=e=>{
 const file=e.target.files[0];
 e.target.value='';
 return importDocument(file);
};
$('#load-example').onclick=async()=>{if(busy)return;busy=true;try{await save();status('正在从本机载入第06场资料…');const response=await fetch('第06场_分镜项目.zip');if(!response.ok)throw Error('未找到示例文件');await importZip(new File([await response.blob()],'第06场_分镜项目.zip'));}catch(e){status(e.message,true);}finally{busy=false;}};
document.addEventListener('input',e=>{if(e.target.matches('.original,.direction,.binding textarea'))sizeTextareas([e.target]);});
let resizeTarget;document.addEventListener('pointerdown',e=>{const t=e.target.tagName==='TEXTAREA'?e.target:e.target.closest('.resize-input');if(t){const r=t.getBoundingClientRect();if(e.clientX>r.right-20&&e.clientY>r.bottom-20)resizeTarget=t;}});document.addEventListener('pointerup',()=>{if(resizeTarget){const height=resizeTarget.getBoundingClientRect().height;resizeTarget.dataset.manualHeight=height;const field=resizeTarget.tagName==='TEXTAREA'?resizeTarget:resizeTarget.querySelector('input'),key=fieldKey(field);if(key){p.heights||={};p.heights[key]=height;schedule();}resizeTarget=null;}});
window.addEventListener('pagehide',()=>save().catch(()=>{}));document.addEventListener('visibilitychange',()=>{if(document.hidden)save().catch(()=>{});});
const stickyResize=new ResizeObserver(()=>{document.documentElement.style.setProperty('--header-h',document.querySelector('header').getBoundingClientRect().height+'px');document.documentElement.style.setProperty('--project-h',document.querySelector('.projectbar').getBoundingClientRect().height+'px');});stickyResize.observe(document.querySelector('header'));stickyResize.observe(document.querySelector('.projectbar'));
document.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'){e.preventDefault();save(true).then(()=>status('已立即保存到本机。')).catch(e=>status(e.message,true));}});
window.addEventListener('beforeunload',e=>{if(busy){e.preventDefault();e.returnValue='';}});
render();if(active)focusShot(active);save().catch(()=>{});status('本机分镜稿已打开。编辑自动缓存，项目存储栏可随时调用旧稿。');
})();
