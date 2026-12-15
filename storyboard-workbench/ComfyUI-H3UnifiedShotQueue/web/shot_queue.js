import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const TYPE = "H3UnifiedShotQueueReferenceToVideo";
const widget = (node, name) => node.widgets.find(w => w.name === name);
function targetResolution(node, mp) {
    const width=Number(resolveInput(node,'width')),height=Number(resolveInput(node,'height'));
    if(!(width>=32&&height>=32))return null;
    const pixels=mp*1024*1024, ratio=width/height;
    return {width:Math.max(32,rounded(Math.sqrt(pixels*ratio)/32)*32),height:Math.max(32,rounded(Math.sqrt(pixels/ratio)/32)*32)};
}
function rounded(value) {

    const base=Math.floor(value), fraction=value-base;

    return fraction===0.5 ? base+(base%2) : Math.round(value);

}

function resolveInput(node, name, seen=new Set()) {

    const input=node.inputs?.find(i=>i.name===name);

    if(input?.link == null)return widget(node,name)?.value;

    const graph=node.graph || app.graph;

    const link=graph.links?.[input.link];

    if(!link || seen.has(link.origin_id))return null;

    seen.add(link.origin_id);

    const source=graph.getNodeById(link.origin_id);if(!source)return null;

    if(source.type==='ResolutionSelector') {

        const aspect=String(resolveInput(source,'aspect_ratio',new Set(seen))).match(/^(\d+):(\d+)/);

        const mp=Number(resolveInput(source,'megapixels',new Set(seen)));

        const multiple=Number(resolveInput(source,'multiple',new Set(seen)));

        if(!aspect || !(mp>0) || !(multiple>0))return null;

        const a=Number(aspect[1]),b=Number(aspect[2]);

        const scale=Math.sqrt(mp*1024*1024/(a*b));

        return rounded((link.origin_slot===0?a:b)*scale/multiple)*multiple;

    }

    if(['PrimitiveInt','PrimitiveNode'].includes(source.type))return resolveInput(source,'value',seen);

    if(source.type==='Reroute' && source.inputs?.length)return resolveInput(source,source.inputs[0].name,seen);

    return null;

}

function syncResolutionWidgets(node) {
    const update=()=>{
        let changed=false;
        for(const name of ['width','height']) {
            if(node.inputs?.find(i=>i.name===name)?.link==null)continue;
            const raw=resolveInput(node,name);
            const value=raw==null?null:Number(raw);
            const target=widget(node,name);
            if(target && Number.isFinite(value) && value>0 && target.value!==value){target.value=value;changed=true;}
        }
        if(changed)node.setDirtyCanvas(true,true);
        node._h3UpdateShotResolution?.();
    };
    clearInterval(node._h3ResolutionTimer);
    node._h3ResolutionUpdate=update;
    update();node._h3ResolutionTimer=setInterval(update,500);
}
function mediaURL(path) {
    path = path.replaceAll("\\", "/");
    const slash = path.lastIndexOf("/");
    const url = `/view?${new URLSearchParams({filename:path.slice(slash+1),subfolder:slash<0?"":path.slice(0,slash),type:"input"})}`;
    return api.apiURL ? api.apiURL(url) : url;
}
function gallery(node, activeIndex = null, running = false) {
    if (!node._h3Gallery) return;
    const shots = JSON.parse(widget(node,"shots_json").value);
    const index = activeIndex ?? Number(widget(node,"shot_index").value);
    const shot = shots[index]; if (!shot) return;
    const root = node._h3Gallery; root.replaceChildren();
    element("div", `${running?"正在生成":"参考图片"} · 镜头 ${index+1} · ${shot.name || ""} · ${shot.duration_seconds == null ? "沿用 length" : shot.duration_seconds+" 秒"}`, root);
    const cards = element("div",undefined,root);
    Object.assign(cards.style,{display:"flex",gap:"8px",flexWrap:"wrap",padding:"8px"});
    let count = 0;
    (shot.images || []).forEach((path,i) => {
        if (!path) return; count++;
        const enabled = shot.images_enabled?.[i] !== false;
        const card = element("div",undefined,cards);
        Object.assign(card.style,{width:"100px",border:"1px solid #64748b",borderRadius:"5px",padding:"3px"});
        const img = element("img",undefined,card); img.src=mediaURL(path); img.title=path;
        Object.assign(img.style,{width:"96px",height:"70px",objectFit:"contain",opacity:enabled?"1":"0.3"});
        const toggle = element("button",enabled?`槽 ${i+1} · 禁用`:`槽 ${i+1} · 启用`,card);
        toggle.disabled=running;
        toggle.onclick=()=>{
            shot.images_enabled ??= Array(7).fill(true);
            shot.images_enabled[i]=!enabled;
            widget(node,"shots_json").value=JSON.stringify(shots,null,2); summary(node);
        };
    });
    if (!count) element("p","未添加参考图 · 点击下方“编辑分镜清单”添加",cards);
}
function summary(node) {
    const shots = JSON.parse(widget(node, "shots_json").value);
    if (!shots.length) {
        node.title="H3 分镜队列 · 暂无镜头";
        widget(node,"shot_index").value=0;


        node.setDirtyCanvas(true,true);return;
    }
    const index = Math.max(0, Math.min(Number(widget(node, "shot_index").value) || 0, shots.length - 1));
    const label = `${index + 1}/${shots.length} · ${shots[index]?.name || "未命名"}`;
    node.title = `H3 分镜队列 · 继续起点 ${label}`;

    node.setDirtyCanvas(true, true);
    gallery(node);
}
async function request(path, data) {
    const response = await api.fetchApi(`/h3unifiedshotqueue/${path}`, data === undefined ? {} : {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data)
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || response.statusText);
    return body;
}
// Keep wheel interaction inside the hovered editor region, including canvas zoom mode.
function scrollRegion(element, height) {
    element.dataset.h3Scroll='true';
    Object.assign(element.style,{maxHeight:height,overflowY:'auto',overscrollBehavior:'contain'});
    element.addEventListener('wheel',event=>{
        if(event.ctrlKey||event.metaKey)return;
        event.stopPropagation();
        if(element.scrollHeight<=element.clientHeight+1)return;
        event.preventDefault();
        element.scrollTop+=event.deltaY*(event.deltaMode===1?20:event.deltaMode===2?element.clientHeight:1);
    },{passive:false});
}

function element(tag, text, parent) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    parent?.append(el);
    return el;
}
function renumberDefaultNames(shots) {
    shots.forEach((shot,i)=>{
        if (shot.auto_name === true || (shot.auto_name !== false && /^镜头\s*\d+$/.test(shot.name || ""))) {
            shot.name=`镜头 ${i+1}`;shot.auto_name=true;
        }
    });
}
const newShot = index => ({ name: `镜头 ${index + 1}`, auto_name:true, prompt: "", images: [], audios: [], duration_seconds: 5,
    filename_prefix: "minimax" });

async function editor(node) {
    const mount = node._h3Editor;
    if (!mount) return;
    const token = node._h3MountToken = (node._h3MountToken || 0) + 1;
    const shots = JSON.parse(widget(node, "shots_json").value);
    if (!Array.isArray(shots)) throw new Error("镜头清单必须是数组");
    renumberDefaultNames(shots);
    let index = Math.max(0, Math.min(widget(node, "shot_index").value, shots.length - 1));
    let assets;
    try { assets = await request("assets"); }
    catch { assets = {images:[],audios:[]}; }
    if (node._h3MountToken !== token) return;
    mount.replaceChildren();
    const dialog = mount;
    dialog.className = "h3-inline-editor";
    element("style", `.h3-inline-editor *{box-sizing:border-box;min-width:0}
      .h3-inline-editor input,.h3-inline-editor select,.h3-inline-editor textarea,.h3-inline-editor button{font:13px sans-serif;color:#e2e8f0;background:#283343;border:1px solid #64748b;border-radius:4px;padding:6px;max-width:100%}
      .h3-inline-editor textarea{resize:vertical;height:300px;min-height:240px;max-height:520px;line-height:1.6;overflow-y:auto}
      .h3-inline-editor p{margin:8px 0 4px;line-height:1.4}
      .h3-inline-editor h3{margin:12px 0 6px}
      .h3-inline-editor button{cursor:pointer}
      .h3-inline-editor .h3-toolbar{display:flex;flex-wrap:wrap;gap:6px;position:sticky;top:0;z-index:20;background:#171e27;padding:8px 0;border-bottom:1px solid #475569}
      .h3-inline-editor .h3-toolbar select{flex:1 1 180px}
      .h3-inline-editor .h3-run-row{display:flex;flex-wrap:nowrap;gap:6px;width:100%;align-items:center;overflow-x:auto;padding-bottom:4px}
      .h3-inline-editor .h3-top-settings{display:flex;flex-wrap:wrap;gap:8px;align-items:center;width:100%}
      .h3-inline-editor .h3-run-row select{min-width:130px}
      .h3-inline-editor .h3-run-row select{flex:1 1 0;width:0}
      .h3-inline-editor .h3-run-row button{flex:0 0 auto;white-space:nowrap}
      .h3-inline-editor .h3-media-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px;overflow:hidden}
      .h3-inline-editor .h3-media-row select{flex:1 1 200px}
      .h3-inline-editor .h3-media-row img{flex:none}
      .h3-inline-editor .h3-media-row input[type=checkbox]{width:18px;height:18px}
      .h3-inline-editor .h3-workspace{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,360px),1fr));gap:12px;align-items:start}
      .h3-inline-editor .h3-prompt-pane,.h3-inline-editor .h3-assets-pane{min-width:0;border:1px solid #475569;border-radius:6px;padding:8px}
      .h3-inline-editor .h3-prompt-actions{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin:6px 0}
      .h3-inline-editor .h3-assets-pane h3{margin-top:0}
      .h3-inline-editor .h3-image-tools{position:sticky;top:0;z-index:2;background:#171e27;padding:4px 0}
      `,dialog);
    element("h3", "H3 分镜队列 · 普通 / 一镜到底", dialog);
    const settings=element('div',undefined);settings.dataset.role='queue-settings';settings.className='h3-top-settings';
    const sizing=element('div',undefined,settings);sizing.className='h3-media-row';
    element('span','编辑区高度',sizing);
    const heightInput=element('input',undefined,sizing);heightInput.type='number';heightInput.min='360';heightInput.max='2400';heightInput.step='40';heightInput.value=String(node.properties?.h3_panel_height||720);heightInput.style.width='90px';heightInput.dataset.role='panel-height';
    heightInput.onchange=()=>node._h3SetPanelHeight?.(Number(heightInput.value));
    element('span','可拖动底部调整条；节点拉高时同步扩展',sizing);
    syncResolutionWidgets(node);
    const toolbar = element("div", undefined, dialog);
    toolbar.className="h3-toolbar";
    const runRow=element("div",undefined,toolbar);runRow.className="h3-run-row";
    const selector = element("select", undefined, runRow);
    const previous=element("button","上一镜",runRow);
    const next=element("button","下一镜",runRow);
    const management=runRow;
    const add = element("button", "添加镜头", management);
    const remove = element("button", "删除当前镜头", management);
    const moveUp = element("button", "上移", management);
    const moveDown = element("button", "下移", management);
    const generateRow=runRow;
    const singleButton=element("button","生成当前镜头",generateRow);
    const continueButton=element("button","",generateRow);
    singleButton.dataset.role="single-shot";
    continueButton.dataset.role="continue-shot";
    selector.dataset.role="shot-selector";
    node._h3ContinueDOM=continueButton;
    node._h3SingleDOM=singleButton;
    const status=element("p","就绪 · 选择镜头后可单独生成或连续生成",dialog);
    status.style.color="#93c5fd";
    node._h3StatusDOM=status;
    const strip=element("div");strip.dataset.role='selected-image-strip';
    Object.assign(strip.style,{display:"flex",gap:"6px",flexWrap:"nowrap",overflowX:"auto",padding:"6px 0"});
    let stripSignature="";
    function updateStrip() {
        const shot=shots[index];
        if(!shot){strip.replaceChildren();stripSignature="";return;}
        const signature=JSON.stringify([index,shot.images,shot.images_enabled]);
        if(signature===stripSignature)return;
        stripSignature=signature;strip.replaceChildren();
        let ordinal=0;
        (shot.images||[]).forEach((path,i)=>{
            if(!path||shot.images_enabled?.[i]===false)return;
            ordinal++;
            const card=element('div',undefined,strip);
            card.style.flex='0 0 86px';
            const caption=element('span',`Picture ${ordinal}`,card);caption.style.display='block';
            const img=element("img",undefined,card);img.src=mediaURL(path);img.title=`点击取消当前镜头使用：${path}`;img.dataset.selectedAsset=path;
            img.style.cursor='pointer';img.tabIndex=0;
            img.onclick=()=>{if(uploading)return;flush();shot.images_enabled??=Array(shot.images.length).fill(true);shot.images_enabled[i]=false;persist();render();};
            img.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();img.onclick();}};
            Object.assign(img.style,{display:'block',width:"82px",height:"62px",objectFit:"contain",border:"1px solid #64748b",borderRadius:"4px",opacity:shot.images_enabled?.[i]===false?"0.3":"1"});
        });
    }
    node.properties ??= {};
    const library=node.properties.h3_asset_library ??= {images:[],audios:[]};
    const hashes=node.properties.h3_asset_hashes ??= {};
    for(const key of ['images','audios']) {
        library[key]=[...new Set([...(library[key]||[]),...shots.flatMap(s=>(s[key]||[]).filter(Boolean))])];
    }
    const clearAll=element('button','一键清空全部素材',settings);
    clearAll.dataset.role='clear-all-assets';
    clearAll.title='清空共享图片、音频及所有镜头引用；保留磁盘文件';
    clearAll.onclick=()=>clearLibrary(['images','audios']);
    const clearButtons={};

    const importing=element('details',undefined,settings);
    element('summary','批量导入镜头 · JSON / ZIP',importing);
    element('p','ZIP 根目录放 shots.json 和引用素材；JSON 引用 input 中已有文件。导入成功后点击运行全部镜头。',importing);
    const importMode=element('select',undefined,importing);
    for(const [value,label] of [['append','追加到现有镜头'],['replace','替换当前镜头清单']]){const option=element('option',label,importMode);option.value=value;}
    importMode.value='append';
    const importInput=element('input',undefined,importing);importInput.type='file';importInput.accept='.json,.zip';importInput.dataset.role='import-project';
    // Capture queue archives before ComfyUI tries to open them as workflows.
    const dropKey = Symbol.for('h3.queue.projectDrop');
    if (typeof window !== 'undefined' && !window[dropKey]) {
        window[dropKey] = true;
        const routeDrop = event => {
            const panel = event.composedPath().find(el => typeof el[dropKey] === 'function');
            const transfer = event.dataTransfer;
            if (!panel || !transfer || !transfer.types.includes('Files')) return;
            if (event.type === 'drop') {
                const files = Array.from(transfer.files);
                if (!files.some(file => /\.(zip|json)$/i.test(file.name))) return;
                event.preventDefault();
                event.stopImmediatePropagation();
                panel[dropKey](files);
            } else {
                event.preventDefault();
                transfer.dropEffect = 'copy';
            }
        };
        window.addEventListener('dragover', routeDrop, true);
        window.addEventListener('drop', routeDrop, true);
    }
    importing.title = '将一个 ZIP 或 JSON 拖到本队列面板即可导入';
    dialog[dropKey] = files => {
        importing.open = true;
        if (files.length !== 1) {
            info.textContent = '请一次只拖入一个 ZIP 或 JSON 镜头包。';
            return;
        }
        importProject(files[0]);
    };
    importInput.onchange = () => importProject(importInput.files?.[0]);
    async function importProject(file) {
        if (!file) return;
        if (uploading) {
            info.textContent = '正在处理素材，请稍后重新导入。';
            return;
        }
        flush();uploading=true;persist();
        const mode=importMode.value;
        try {
            const body=new FormData();body.append('file',file);
            const response=await api.fetchApi('/h3unifiedshotqueue/import',{method:'POST',body});
            const result=await response.json();if(!response.ok)throw new Error(result.error||'导入失败');
            flush();
            const first=mode==='replace'?0:shots.length;
            if(mode==='replace')shots.splice(0,shots.length);
            shots.push(...result.shots);index=first;
            for(const key of ['images','audios'])for(const path of result.assets[key]){addShared(key,path);if(!assets[key].includes(path))assets[key].push(path);}
            flush=()=>{};render();persist();
            info.textContent=`已导入 ${result.shots.length} 个镜头。请检查提示词与素材后运行。`;
        }catch(error){info.textContent=`导入失败：${error.message||error}`;}
        finally{uploading=false;persist();importInput.value='';}
    }
    const results=element('details');results.open=false;
    const resultTitle=element('summary','生成结果（0）',results);
    const resultView=element('div',undefined,results);
    resultView.dataset.role='result-list';scrollRegion(resultView,'120px');
    let resultSignature='';
    node._h3RenderResults=()=>{
        const entries=node.properties.h3_results||[];
        const signature=JSON.stringify(entries);if(signature===resultSignature)return;resultSignature=signature;
        resultView.replaceChildren();resultTitle.textContent=`生成结果（${entries.reduce((n,e)=>n+(e.files?.length||0),0)}）`;
        for(const entry of entries)for(const rawPath of entry.files||[]){
            const path=rawPath.replaceAll('\\','/');
            const card=element('div',undefined,resultView);
            Object.assign(card.style,{fontSize:'12px',lineHeight:'1.8',overflowWrap:'anywhere'});
            const split=path.lastIndexOf('/');
            const url=api.apiURL('/view?'+new URLSearchParams({type:'output',filename:path.slice(split+1),subfolder:split<0?'':path.slice(0,split)}));
            const link=element('a',`镜头 ${entry.index+1} · ${entry.name||''} · ${path.split('/').pop()}`,card);link.style.color='#93c5fd';link.title='在新标签页打开视频';link.href=url;link.target='_blank';link.rel='noopener';

        }
    };
    node._h3RenderResults();
    const refreshResults=element('button','刷新生成结果',results);
    refreshResults.onclick=()=>{node._h3RunId=node.properties.h3_last_run_id;monitor(node);};
    const content = element("div", undefined, dialog);content.className='h3-workspace';content.dataset.role='editing-workspace';
    const save = element("button", "保存当前镜头", runRow);save.dataset.role='save-shot';
    const close = element("button", "刷新素材列表", settings);
    toolbar.append(settings);dialog.append(results);
    const info = element("p", "空素材槽位不会传给原生 H3；标签序号按非空素材的实际顺序排列。", dialog);
    let flush = () => {};
    let uploading = false;
    function persist() {
        flush();
        widget(node,"shots_json").value=JSON.stringify(shots,null,2);
        widget(node,"shot_index").value=index;
        summary(node);
        updateStrip();
        node._h3UpdateShotResolution?.();
        // Update names without replacing focused fields while typing.
        for (let i=0;i<selector.options.length;i++) selector.options[i].textContent=`${i+1}. ${shots[i].name || "未命名"}`;
        continueButton.textContent=shots.length ? `从镜头 ${index+1}/${shots.length} 生成到最后` : "暂无镜头";
        continueButton.disabled=!shots.length || uploading;
        singleButton.disabled=!shots.length || uploading;
        clearAll.disabled=uploading||!library.images.length&&!library.audios.length;
        for(const key of ['images','audios'])if(clearButtons[key])clearButtons[key].disabled=uploading||!library[key].length;
    }
    dialog.oninput = event => { if (event.target !== selector && event.target.type !== "file") persist(); };
    dialog.onchange = event => { if (event.target !== selector && event.target.type !== "file") persist(); };
    node._h3FlushInline = persist;
    function addShared(key,path) {
        if(!library[key].includes(path))library[key].push(path);
    }
    async function uploadShared(key,files) {
        if(uploading)return;
        uploading=true;
        for(const c of [selector,previous,next,add,remove,moveUp,moveDown,singleButton,continueButton,save,close])c.disabled=true;
        try {
            for(const file of files) {
                const valid=key==='images'?/\.(png|jpe?g|webp|bmp|tiff?)$/i:/\.(wav|mp3|flac|ogg|m4a|aac|opus)$/i;
                if(!valid.test(file.name))throw new Error(`不支持的文件格式：${file.name}`);
                const digest=globalThis.crypto?.subtle ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join('') : null;
                const hashKey=digest?key+':'+digest:null;
                let path=hashKey?hashes[hashKey]:null;
                if(!path || !assets[key].includes(path)) {
                    const data=new FormData();data.append('image',file);data.append('type','input');data.append('subfolder','h3shotqueue');data.append('overwrite','false');
                    const response=await api.fetchApi('/upload/image',{method:'POST',body:data});
                    if(!response.ok)throw new Error(await response.text());
                    const result=await response.json();path=result.subfolder?`${result.subfolder}/${result.name}`:result.name;
                    if(hashKey)hashes[hashKey]=path;
                    if(!assets[key].includes(path))assets[key].push(path);
                }
                addShared(key,path);
                info.textContent=`已加入共享库：${file.name}。在下方为当前镜头勾选。`;
            }
        } catch(error){info.textContent=String(error);}
        finally {
            uploading=false;flush();render();persist();
            for(const c of [add,close])c.disabled=false;
        }
    }
    function deleteAsset(key,path) {
        if(uploading)return;flush();
        library[key]=library[key].filter(v=>v!==path);
        for(const shot of shots){
            const old=shot[key]||[];
            if(key==='images')shot.images_enabled=old.flatMap((v,i)=>v===path?[]:[shot.images_enabled?.[i]!==false]);
            shot[key]=old.filter(v=>v!==path);
        }
        render();persist();
        info.textContent='已移除素材及所有镜头引用，磁盘文件保留。请检查提示词中的素材编号。';
    }
    function clearLibrary(keys) {
        if(uploading)return;
        flush();
        for(const key of keys){
            library[key]=[];
            for(const shot of shots){
                shot[key]=[];
                if(key==='images')shot.images_enabled=[];
            }
        }
        render();persist();
        const label=keys.length===2?'图片和音频':keys[0]==='images'?'图片':'音频';
        info.textContent=`已清空共享${label}及所有镜头对应引用，磁盘文件保留。`;
    }
    function uploadControls(key,label,container) {
            const row=element('div',undefined,container);row.className='h3-media-row';
            const upload=element('input',undefined,row);upload.type='file';upload.multiple=true;upload.accept=key==='images'?'image/*':'audio/*';upload.dataset.role='upload-'+key;
            upload.onchange=()=>uploadShared(key,Array.from(upload.files||[]));
            const existing=element('select',undefined,row);existing.dataset.role='existing-'+key;
            const blank=element('option','从 input 已有素材中添加',existing);blank.value='';
            for(const path of assets[key]){const option=element('option',path,existing);option.value=path;}
            const addExisting=element('button','加入共享库',undefined);row.append(addExisting);addExisting.dataset.role='add-'+key;
            addExisting.onclick=()=>{if(uploading||!existing.value)return;flush();addShared(key,existing.value);render();persist();};
            const clear=element('button',`一键清空${label}`,row);
            clear.dataset.role='clear-'+key;
            clear.title=`清空共享${label}及所有镜头对应引用；保留磁盘文件`;
            clear.disabled=uploading||!library[key].length;
            clear.onclick=()=>clearLibrary([key]);
            clearButtons[key]=clear;
            const drop=element('div',`拖入多份${label}统一上传；相同内容自动复用`,container);
            Object.assign(drop.style,{padding:'10px',border:'1px dashed #64748b',margin:'6px 0'});
            drop.ondragover=e=>{e.preventDefault();e.stopPropagation();};
            drop.ondrop=async e=>{
                e.preventDefault();e.stopPropagation();
                if(e.dataTransfer.files.length){await uploadShared(key,Array.from(e.dataTransfer.files));return;}
                try {
                    const url=new URL(e.dataTransfer.getData('text/uri-list')||e.dataTransfer.getData('text/plain'),location.href);
                    if(url.origin!==location.origin||!url.pathname.endsWith('/view'))throw new Error('请拖入本地文件或 ComfyUI 素材预览');
                    const response=await fetch(url);if(!response.ok)throw new Error('读取预览失败');
                    await uploadShared(key,[new File([await response.blob()],url.searchParams.get('filename')||'image.png')]);
                }catch(error){info.textContent=String(error);}
            };
    }
    const gridPositions={};
    function render() {
        for(const key of ['images','audios']){const old=content.querySelector?.(`[data-role="assignment-${key}"]`);if(old)gridPositions[key]=old.scrollTop;}
        updateStrip();
        selector.replaceChildren();
        shots.forEach((s, i) => {
            const opt = element("option", `${i + 1}. ${s.name || "未命名"}`, selector);
            opt.value = String(i);
        });
        selector.value = String(index);
        content.replaceChildren();
        const promptPane=element('section',undefined,content);promptPane.className='h3-prompt-pane';promptPane.dataset.role='prompt-pane';
        const mediaPane=element('section',undefined,content);mediaPane.className='h3-assets-pane';mediaPane.dataset.role='assets-pane';
        const shot = shots[index];
        selector.disabled=!shots.length;
        remove.disabled=!shots.length;
        moveUp.disabled=index<=0 || !shots.length;
        moveDown.disabled=index>=shots.length-1;
        save.disabled=!shots.length;
        previous.disabled=index<=0 || !shots.length;
        next.disabled=index>=shots.length-1;
        if(!shot){
            flush=()=>{};
            element("p","镜头已全部删除。点击“添加镜头”从镜头 1 重新开始。",content);
            return;
        }
        function field(label, value, multiline = false, parent=promptPane) {
            element("p", label, parent);
            const input = element(multiline ? "textarea" : "input", undefined, parent);
            input.value = value || "";
            input.style.width = "98%";
            if (multiline) {input.rows=14;input.dataset.role='shot-prompt';scrollRegion(input,'520px');}
            return input;
        }
        const name = field("镜头名称", shot.name);
        name.dataset.role='shot-name';
        name.oninput=()=>{shot.auto_name=false;};
        const resolutionRow=element('div',undefined,promptPane);resolutionRow.className='h3-prompt-actions';
        const mp=element('select',undefined,resolutionRow);
        mp.setAttribute?.('aria-label','输出分辨率');
        for (const value of [1.2,0.7]) { const option=element('option',value+' MP',mp); option.value=String(value); }
        mp.value=String(shot.generation_mp??1.2);
        const resolutionInfo=element('span',undefined,resolutionRow);resolutionInfo.dataset.role='shot-resolution-info';
        node._h3UpdateShotResolution=()=>{const value=Number(mp.value);const size=targetResolution(node,value);resolutionInfo.textContent=size?`${size.width} × ${size.height}`:'按工作流画幅比例计算';};
        mp.onchange=()=>{node._h3UpdateShotResolution();persist();};
        node._h3UpdateShotResolution();
        const prompt = field("当前镜头提示词", shot.prompt, true);
        const routeLabel=element('p','',promptPane);
        const route=element('select',undefined,promptPane);
        route.setAttribute?.('aria-label','生成方式');
        for(const [key,label] of [['auto','自动识别'],['single','单段直出 · 完整对白'],['long','一镜到底 · 分段续接']]){
            const option=element('option',label,route);option.value=key;
        }
        route.value=shot.generation_mode||'auto';
        const windowSeconds=element('input',undefined,promptPane);
        windowSeconds.type='number';windowSeconds.min='3';windowSeconds.max='10';windowSeconds.step='0.25';
        windowSeconds.value=String(shot.window_seconds??6);
        windowSeconds.setAttribute?.('aria-label','长镜采样窗口秒数');
        const windowLabel=element('span','长镜采样窗口（秒；显存不足可降至 4–5 秒）',promptPane);
        const duration = field("本镜头时长（秒，24 fps，按原公式对齐 H3 帧数；留空沿用 length）", shot.duration_seconds ?? "");
        duration.placeholder=shot.require_reference_video?"留空 = 跟随参考视频时长":"留空 = 按入口决定";
        duration.dataset.role='shot-duration';
        duration.type="number"; duration.min="0.01"; duration.max="149"; duration.step="0.01";
        const segmentVisuals=field('长镜每段用图及首尾职责（可选，JSON）',shot.segment_visuals===undefined?'':JSON.stringify(shot.segment_visuals,null,2),true);
        segmentVisuals.dataset.role='segment-visuals';segmentVisuals.rows=5;
        segmentVisuals.setAttribute?.('aria-label','长镜每段用图及首尾职责');
        element('p','编号对应本镜启用图片。例：[ {"pictures":[1,2],"start":1,"end":2}, {"pictures":[2],"start":2} ]。pictures 按本段顺序重新编号；续段开头以生成尾帧接续，start只作目标图参考。未设置时沿用原本素材绑定，不自动猜首尾帧。',promptPane);
        const longText=element('details',undefined,promptPane);
        longText.open=Boolean(shot.segment_prompts?.length || shot.continuation_prompt);
        element('summary','长镜分段文字（可选）',longText);
        const segmentPrompts=field('逐段提示词：每段之间另起一行写 ---',Array.isArray(shot.segment_prompts)?shot.segment_prompts.join('\n---\n'):'',true,longText);
        segmentPrompts.dataset.role='segment-prompts';segmentPrompts.rows=6;
        const continuation=field('通用续段提示词（不填逐段提示词时才用）',shot.continuation_prompt??'',true,longText);
        continuation.dataset.role='continuation-prompt';continuation.rows=4;
        element('p','逐段提示词从第1段开始填，数量要与实际段数一致；填了就覆盖“当前镜头提示词”。默认6秒窗口下，12秒约分3段。每段只写该段的新动作或台词。',longText);
        const tabs=element('div',undefined,mediaPane);tabs.className='h3-prompt-actions';
        for(const key of ['images','audios']){const tab=element('button',key==='images'?'图片':'音频',tabs);tab.dataset.role='asset-tab-'+key;tab.onclick=()=>{if(uploading)return;flush();node.properties.h3_asset_tab=key;render();persist();};}
        for(const [key,limit,label] of [['images',7,'本镜头参考图片'],['audios',3,'本镜头参考音频']]) {
            const panel=element('div',undefined,mediaPane);panel.dataset.role='asset-panel-'+key;panel.hidden=(node.properties.h3_asset_tab||'images')!==key;
            element('h3',label+' · 点击选择',panel);
            if(key==='images'){element('p','已选参考图 · 点击取消，编号对应提示词',panel);panel.append(strip);}
            const uploads=element('details',undefined,panel);uploads.dataset.role='upload-management-'+key;
            element('summary','上传 / 管理共享'+(key==='images'?'图片':'音频'),uploads);
            uploadControls(key,key==='images'?'图片':'音频',uploads);
            const grid=element('div',undefined,panel);
            Object.assign(grid.style,{display:'flex',flexWrap:'wrap',gap:'8px'});
            grid.dataset.role='assignment-'+key;scrollRegion(grid,key==='images'?'1200px':'270px');
            if(key==='images') {
                const controls=element('div',undefined,panel);controls.className='h3-media-row h3-image-tools';
                panel.insertBefore?.(controls,grid);
                const prefs=node.properties.h3_image_view??={height:440,size:180,width:100};
                const apply=()=>{
                    Object.assign(grid.style,{height:prefs.height+'px',width:prefs.width+'%',maxWidth:'100%',alignContent:'flex-start'});
                    if(grid.style.setProperty)grid.style.setProperty('--h3-image-size',prefs.size+'px');
                    node.setDirtyCanvas?.(true);
                };
                for(const [label,size] of [['紧凑',120],['大图',240],['自动',180]]){const preset=element('button',label,controls);preset.dataset.role='image-size-'+size;preset.onclick=()=>{prefs.size=size;apply();persist();};}
                const advanced=element('details',undefined,controls);element('summary','精细调整',advanced);
                for(const [key,label,min,max,step] of [['height','区域高度',180,1200,20],['size','图片大小',96,480,8],['width','区域宽度',40,100,5]]){
                    element('span',label,advanced);
                    const slider=element('input',undefined,advanced);slider.type='range';slider.min=String(min);slider.max=String(max);slider.step=String(step);slider.value=String(prefs[key]);slider.dataset.role='image-view-'+key;slider.style.width='130px';
                    const value=element('span',String(prefs[key]),advanced);
                    slider.oninput=()=>{prefs[key]=Math.max(min,Math.min(max,Number(slider.value)));value.textContent=String(prefs[key]);apply();};
                }
                const enlarge=element('button','整体放大',controls);enlarge.onclick=()=>{flush();Object.assign(prefs,{height:900,size:280,width:100});node._h3SetPanelHeight?.(1200);render();persist();};
                const reset=element('button','恢复大小',controls);reset.onclick=()=>{flush();Object.assign(prefs,{height:480,size:180,width:100});render();persist();};
                apply();
            }
            if(!library[key].length)element('p','在此上传或拖入素材，再勾选供当前镜头使用',grid);
            for(const path of library[key]) {
                const card=element('div',undefined,grid);
                Object.assign(card.style,{width:key==='images'?'min(100%, calc(var(--h3-image-size, 180px) + 16px))':'220px',flexShrink:'0',border:'1px solid #64748b',padding:'6px',borderRadius:'5px',overflow:'hidden'});
                const cardHead=element('div',undefined,card);Object.assign(cardHead.style,{display:'flex',alignItems:'center',gap:'4px'});
                const usage=element('label',undefined,cardHead);usage.style.flex='1';
                const removeAsset=element('button','×',cardHead);removeAsset.type='button';removeAsset.dataset.removeAsset=path;removeAsset.dataset.kind=key;
                removeAsset.title='从素材库和所有镜头删除引用（保留磁盘文件）';removeAsset.setAttribute?.('aria-label','删除素材 '+path.split('/').pop());
                Object.assign(removeAsset.style,{padding:'0 5px',fontSize:'18px',lineHeight:'22px',color:'#fca5a5'});
                removeAsset.onclick=e=>{e?.preventDefault?.();e?.stopPropagation?.();deleteAsset(key,path);};
                const check=element('input',undefined,usage);check.type='checkbox';check.dataset.asset=path;check.dataset.kind=key;
                const position=(shot[key]||[]).indexOf(path);
                check.checked=position>=0 && (key!=='images'||shot.images_enabled?.[position]!==false);
                const ordinal=key==='images' ? (shot.images||[]).slice(0,position+1).filter((v,i)=>v&&shot.images_enabled?.[i]!==false).length : position+1;
                element('span',check.checked?` ${key==='images'?'Picture':'Audio'} ${ordinal}`:' 使用',usage);
                const preview=element(key==='images'?'img':'audio',undefined,card);preview.src=mediaURL(path);
                if(key==='images'){
                    Object.assign(preview.style,{display:'block',width:'100%',height:'calc(var(--h3-image-size, 180px) * 0.75)',objectFit:'contain',cursor:'pointer'});
                    preview.dataset.previewAsset=path;preview.title='点击图片选择 / 取消';preview.tabIndex=0;
                    preview.onclick=()=>{if(uploading)return;check.checked=!check.checked;check.onchange();};
                    preview.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();preview.onclick();}};
                    if(check.checked)card.style.borderColor='#60a5fa';
                }
                else {preview.controls=true;preview.preload='none';preview.style.width='200px';}
                const caption=element('div',path.split('/').pop(),card);caption.title=path;
                Object.assign(caption.style,{overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'});
                check.onchange=()=>{
                    flush();shot[key]??=[];
                    let at=shot[key].indexOf(path);
                    if(key==='images') {
                        shot.images_enabled??=Array(7).fill(true);
                        if(check.checked) {
                            const active=shot.images.filter((value,i)=>value&&value!==path&&shot.images_enabled[i]!==false);
                            if(active.length>=7){check.checked=false;info.textContent='每镜头最多启用 7 张参考图';return;}
                            // Re-enabled references join the end, not their historical slot.
                            shot.images=[...active,path];
                            shot.images_enabled=shot.images.map(()=>true);
                        } else if(at>=0)shot.images_enabled[at]=false;
                    } else if(check.checked && at<0) {
                        shot.audios=shot.audios.filter(Boolean);
                        if(shot.audios.length>=limit){check.checked=false;info.textContent='每镜头最多选择 3 份参考音频';return;}
                        shot.audios.push(path);
                    } else if(!check.checked) shot.audios=shot.audios.filter(v=>v!==path);
                    persist();render();
                };
            }
        }
        for(const key of ['images','audios']){const grid=content.querySelector?.(`[data-role="assignment-${key}"]`);if(grid)grid.scrollTop=gridPositions[key]||0;}
        const updateRoute=()=>{routeLabel.textContent=route.value==='long'||(route.value==='auto'&&Number(duration.value)>10)?'一镜到底 · 分段续接':route.value==='auto'&&(shot.videos?.length||shot.reference_video)?'自动 · 按实际参考视频时长判断':'单段直出';};
        updateRoute();route.onchange=()=>{updateRoute();persist();};duration.oninput=updateRoute;
        flush = () => {
            const segmentText=segmentPrompts.value.trim();
            if(segmentText) shot.segment_prompts=segmentText.split(/^[ \t]*---[ \t]*\r?$/m).map(text=>text.trim());
            else delete shot.segment_prompts;
            if(continuation.value.trim()) shot.continuation_prompt=continuation.value.trim();
            else delete shot.continuation_prompt;
            const raw=segmentVisuals.value.trim();
            if(!raw) delete shot.segment_visuals;
            else { try { shot.segment_visuals=JSON.parse(raw); } catch (_) { shot.segment_visuals=raw; } }
            Object.assign(shot, { generation_mode:route.value, generation_mp:Number(mp.value), window_seconds:Number(windowSeconds.value||6), name: name.value, prompt: prompt.value,
                duration_seconds: duration.value === "" ? null : Number(duration.value),
                filename_prefix: "minimax" });
        };
    }
    function choose(value) {
        const next=Number(value);
        if(!Number.isInteger(next)||next<0||next>=shots.length)return;
        if(next!==index){flush();index=next;render();}
        persist();
    }
    selector.oninput = () => choose(selector.value);
    selector.onchange = () => choose(selector.value);
    continueButton.onclick=async()=>{
        if(uploading)return;
        choose(selector.value);
        if(!shots.length)return;
        try {await start(node,index);}
        catch(error){info.textContent=`启动失败：${error.message || error}`;}
    };
    singleButton.onclick=async()=>{
        if(uploading)return;
        choose(selector.value);
        if(!shots.length)return;
        try {await start(node,index,null,{mode:"single"});}
        catch(error){status.textContent=`启动失败：${error.message || error}`;}
    };
    node._h3SelectInline = value => { flush(); index=value; render(); persist(); };
    previous.onclick=()=>{if(!uploading)choose(index-1);};
    next.onclick=()=>{if(!uploading)choose(index+1);};
    add.onclick = () => {
        flush();
        const added=shots[index]?JSON.parse(JSON.stringify(shots[index])):newShot(shots.length);
        added.name=`镜头 ${shots.length+1}`;added.auto_name=true;
        shots.push(added);renumberDefaultNames(shots);index=shots.length-1;render();persist();
    };
    remove.onclick = () => { if (shots.length) { shots.splice(index, 1); renumberDefaultNames(shots); index = Math.max(0,Math.min(index, shots.length - 1)); render(); persist(); } };
    function move(delta) {
        flush(); const next = index + delta;
        if (next < 0 || next >= shots.length) return;
        [shots[index], shots[next]] = [shots[next], shots[index]]; renumberDefaultNames(shots); index = next; render(); persist();
    }
    moveUp.onclick = () => move(-1); moveDown.onclick = () => move(1);
    save.onclick = () => {
        persist(); info.textContent="当前镜头已保存到节点；保存工作流即可写入 JSON 文件。";
    };
    close.onclick = () => { persist(); editor(node); };

    render();
    persist();
    if(node.properties.h3_last_run_id){node._h3RunId=node.properties.h3_last_run_id;monitor(node);}
    const handle=element('div','↕ 拖动调整编辑区高度',dialog);handle.dataset.role='panel-resize';
    Object.assign(handle.style,{cursor:'ns-resize',textAlign:'center',padding:'8px',borderTop:'1px solid #64748b',touchAction:'none'});
    handle.onpointerdown=e=>{
        e.preventDefault();e.stopPropagation();
        const y=e.clientY,initial=node.properties.h3_panel_height||720;
        const scale=dialog.getBoundingClientRect().height/dialog.offsetHeight||1;
        const move=event=>{node._h3SetPanelHeight(initial+(event.clientY-y)/scale);heightInput.value=String(node.properties.h3_panel_height);};
        const up=()=>{document.removeEventListener('pointermove',move,true);document.removeEventListener('pointerup',up,true);};
        document.addEventListener('pointermove',move,true);document.addEventListener('pointerup',up,true);
    };
    node._h3SetPanelHeight?.(node.properties.h3_panel_height||720);
    node.setSize?.([Math.max(node.size?.[0]||0,860),Math.max(node.size?.[1]||0,node.computeSize?.()[1]||0)]);
}

async function start(node, startIndex = 0, graph = null, options = {}) {
    node._h3FlushInline?.();
    if(!JSON.parse(widget(node,"shots_json").value).length)throw new Error("没有可运行的镜头，请先添加镜头并填写内容");
    graph ??= await app.graphToPrompt();
    const result = await request("start", { prompt: graph.output, node_id: String(node.id),
        start_index: startIndex,
        mode: options.mode || "remaining",
        extra_data: { extra_pnginfo: { workflow: graph.workflow }, ...(options.previewMethod ? { preview_method: options.previewMethod } : {}) }, client_id: api.clientId });
    node._h3RunId = result.run_id;
    node.properties.h3_last_run_id=result.run_id;
    monitor(node);
    return result;
}
async function monitor(node) {
    if (node._h3Monitoring) return;
    node._h3Monitoring = true;
    try {
        while (app.graph?.getNodeById(node.id) === node) {
            const suffix = node._h3RunId ? `?run_id=${encodeURIComponent(node._h3RunId)}` : "";
            const state = await request(`status${suffix}`);
            if (state.id) node._h3RunId = state.id;
            if (state.node_id && state.node_id !== String(node.id)) break;
            if(state.completed){node.properties.h3_results=state.completed;node._h3RenderResults?.();}
            const phases = { queued: "等待执行", generating: "生成及保存", verifying_mp4: "验证 MP4",
                cleaning: "清理缓存", barrier_done: "确认工作流完成", complete: "全部完成", failed: "失败",
                interrupted: "运行已中断", cancelled: "已停止", idle: "空闲", starting: "启动中" };
            const phase = state.phase === "running" ? state.ticket?.phase : state.phase;
            gallery(node, state.phase === "running" ? state.index : null, state.phase === "running");
            if(node._h3StatusDOM)node._h3StatusDOM.textContent = `${phases[phase] || phase} · 镜头 ${(state.index ?? 0) + 1}/${state.total || 0} · ${state.shot_name || ""} · 已完成 ${state.completed?.length || 0}/${state.planned ?? state.total ?? 0}${state.error ? " · "+state.error : ""}`;
            node.setDirtyCanvas(true);
            if (["complete", "failed", "cancelled", "idle", "interrupted"].includes(state.phase)) {
                if (state.error) alert(`分镜队列已停止：${state.error}\n已保存的镜头不会自动重试。`);
                break;
            }
            await new Promise(resolve => setTimeout(resolve, 1000));
        }
    } catch (error) { if(node._h3StatusDOM)node._h3StatusDOM.textContent=`状态连接失败，服务器可能仍在运行。${error}`; }
    finally { node._h3Monitoring = false; }
}
app.registerExtension({
    name: "H3.UnifiedShotQueue",
    async setup() {
        const original = api.queuePrompt;
        api.queuePrompt = async function (number, graph, options) {
            const entries = Object.entries(graph.output || {}).filter(([, n]) => n.class_type === TYPE);
            if (!entries.length) return original.apply(this, arguments);
            if (entries.length !== 1) throw new Error("一次运行只支持一个 H3 分镜队列节点");
            if (options?.partialExecutionTargets?.length) throw new Error("分镜队列需要完整视频保存链路，请使用普通运行或节点上的队列按钮");
            const node = app.graph.getNodeById(Number(entries[0][0]));
            if (!node) throw new Error("无法定位画布上的 H3 分镜队列节点");
            // Return the real first prompt ID so the native queue UI tracks it.
            return start(node, 0, graph, options);
        };
    },
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== TYPE) return;
        const original = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            original?.apply(this, arguments);
            for (const name of ["shots_json","shot_index","run_token"]) {
                const field=widget(this,name);
                if (!field) continue;
                // Keep values/serialization intact; these are edited by the panel.
                field.type=typeof field.computeLayoutSize==="function"?"hidden":"converted-widget";
                field.computeLayoutSize=()=>({minHeight:0,maxHeight:0,minWidth:0});
                field.computeSize=()=>[0,-4];
                if (field.inputEl) field.inputEl.style.display="none";
                if (field.element) field.element.style.display="none";
                if (field.options) {
                    field.options.getMinHeight=()=>0;
                    field.options.getMaxHeight=()=>0;
                }
            }
            if (this.addDOMWidget) {
                const root=element("div");
                Object.assign(root.style,{background:"#171e27",color:"#e2e8f0",height:"720px",width:"100%",overflowY:"auto",overflowX:"hidden",padding:"10px",boxSizing:"border-box",overscrollBehavior:"contain"});
                for (const name of ["pointerdown","keydown","wheel"]) root.addEventListener(name,event=>event.stopPropagation());
                this._h3Editor=root;
                this.properties??={};
                root.dataset.h3Scroll='true';
                const wheel=event=>{
                    if(event.ctrlKey||event.metaKey)return;
                    const path=event.composedPath?.()||[];
                    if(!path.includes(root))return;
                    const region=path.find(el=>el?.dataset?.h3Scroll==='true'&&el.scrollHeight>el.clientHeight+1)||root;
                    event.preventDefault();event.stopImmediatePropagation();
                    region.scrollTop+=event.deltaY*(event.deltaMode===1?20:event.deltaMode===2?region.clientHeight:1);
                };
                globalThis.document?.addEventListener?.('wheel',wheel,{capture:true,passive:false});
                this._h3DisposeWheel=()=>globalThis.document?.removeEventListener?.('wheel',wheel,true);
                this._h3SetPanelHeight=(value,resizeNode=true)=>{
                    if(!Number.isFinite(value))return;
                    const height=Math.round(Math.max(360,Math.min(2400,value)));
                    const before=this.properties.h3_panel_height||720;
                    this.properties.h3_panel_height=height;root.style.height=height+'px';
                    if(resizeNode&&this.size&&height!==before){this._h3Sizing=true;try{this.setSize?.([this.size[0],this.size[1]+height-before]);}finally{this._h3Sizing=false;}}
                    this.setDirtyCanvas?.(true,true);
                };
                const display=this.addDOMWidget("分镜编辑与参考预览","div",root,{serialize:false,getMinHeight:()=>this.properties.h3_panel_height||720,getMaxHeight:()=>this.properties.h3_panel_height||720});
                display.serialize=false;
                display.computeSize=()=>[520,this.properties.h3_panel_height||720];
            }
            const safe = fn => () => Promise.resolve().then(fn).catch(error => alert(String(error)));
            this.addWidget("button", "运行全部镜头（从镜头 1 开始）", null, safe(() => start(this, 0)), { serialize: false });
            queueMicrotask(() => { try { summary(this); editor(this).catch(console.error); } catch {} });
        };
        const resized=nodeType.prototype.onResize;
        nodeType.prototype.onResize=function(size){
            const before=this._h3LastNodeHeight;this._h3LastNodeHeight=size?.[1];
            if(!this._h3Sizing&&Number.isFinite(before)&&Number.isFinite(size?.[1]))this._h3SetPanelHeight?.((this.properties?.h3_panel_height||720)+size[1]-before,false);
            return resized?.apply(this,arguments);
        };
        const configured = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            configured?.apply(this, arguments);
            try { summary(this); editor(this).catch(console.error); } catch {}
        };
        const removed=nodeType.prototype.onRemoved;
        nodeType.prototype.onRemoved=function(){this._h3DisposeWheel?.();clearInterval(this._h3ResolutionTimer);this._h3MountToken=(this._h3MountToken||0)+1;return removed?.apply(this,arguments);};
    }
});
