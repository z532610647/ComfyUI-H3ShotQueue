import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const SOURCE = "H3UnifiedReferenceVideo";
const RESULT = "H3UnifiedResultPreview";
const QUEUE = "H3UnifiedShotQueueReferenceToVideo";
const urlFor = (path,type) => {
    const name=path.replaceAll("\\","/");
    const i=name.lastIndexOf("/");
    return api.apiURL("/view?"+new URLSearchParams({type,filename:name.slice(i+1),subfolder:i<0?"":name.slice(0,i)}));
};
function player(node,title){
    const root=document.createElement("div");
    root.style.cssText="padding:8px;color:#ddd;background:#222";
    const label=document.createElement("div");
    label.textContent=title;
    root.append(label);
    const video=document.createElement("video");
    video.controls=true;video.preload="metadata";video.playsInline=true;
    video.style.cssText="display:block;width:100%;max-height:300px;margin-top:6px";
    root.append(video);
    node.addDOMWidget("h3_video_player","video",root,{serialize:false});
    return {root,label,video};
}
function selectSource(node){
    const view=player(node,"选择参考视频；也可使用 input 中已有文件");
    const file=node.widgets.find(w=>w.name==="file");
    if(!file)return;
    const choose=document.createElement("select");
    choose.setAttribute("aria-label","已有参考视频");
    view.root.append(choose);
    const upload=document.createElement("input");
    upload.type="file";upload.accept="video/*,.mkv,.avi,.m4v";
    view.root.append(upload);
    function show(){
        const filename=String(file.value||"").trim();
        if(filename){
            const url=urlFor(filename,"input");
            if(view.video.getAttribute("src")!==url)view.video.setAttribute("src",url);
        }else view.video.removeAttribute("src");
    }
    function set(name){
        file.value=name;
        show();
        node.setDirtyCanvas?.(true,true);
        node.graph?.change?.();
    }
    async function reload(){
        const res=await api.fetchApi("/h3unifiedshotqueue/assets");
        if(!res.ok)throw Error("无法读取 input 目录");
        const assets=await res.json();
        const names=Array.from(new Set([String(file.value||"").trim(),...(assets.videos||[])])).filter(Boolean);
        choose.replaceChildren(new Option("无参考视频",""),...names.map(n=>new Option(n,n)));
        choose.value=file.value||"";
        show();
    }
    const refresh=document.createElement("button");
    refresh.textContent="刷新视频列表";
    view.root.append(refresh);
    refresh.onclick=()=>reload().catch(e=>view.label.textContent=e.message);
    choose.onchange=()=>set(choose.value);
    upload.onchange=async()=>{
        const media=upload.files?.[0];
        if(!media)return;
        upload.disabled=true;
        try{
            if(!/\.(mp4|mov|mkv|webm|avi|m4v)$/i.test(media.name))throw Error("请选择支持的视频文件");
            const body=new FormData();
            body.append("image",media,media.name);
            body.append("type","input");
            body.append("subfolder","h3shotqueue/videos");
            const res=await api.fetchApi("/upload/image",{method:"POST",body});
            if(!res.ok)throw Error(`上传失败 (${res.status})`);
            const saved=await res.json();
            set([saved.subfolder,saved.name].filter(Boolean).join("/"));
            await reload();
            view.label.textContent="参考视频已设置";
        }catch(e){view.label.textContent=e.message;}
        finally{upload.disabled=false;upload.value="";}
    };
    const callback=file.callback;
    file.callback=function(...args){
        const result=callback?.apply(this,args);
        show();return result;
    };
    const configure=node.onConfigure;
    node.onConfigure=function(...args){
        const result=configure?.apply(this,args);
        show();refresh.onclick();return result;
    };
    queueMicrotask(()=>refresh.onclick());
}
function selectResult(node){
    const view=player(node,"成片预览 · 选择已保存的镜头");
    const select=document.createElement("select");
    select.setAttribute("aria-label","已保存成片");
    view.root.append(select);
    let signature,active;
    const play=()=>{
        const path=select.value;
        active=path;
        if(path)view.video.src=urlFor(path,"output");
        else view.video.removeAttribute("src");
    };
    select.onchange=play;
    const refresh=()=>{
        const queues=(node.graph?._nodes||app.graph?._nodes||[]).filter(n=>(n.comfyClass||n.type)===QUEUE);
        const items=queues.flatMap(n=>(n.properties?.h3_results||[]).flatMap(e=>(e.files||[]).map(path=>[path,`镜头 ${e.index+1} · ${e.name||""} · ${path.split("/").at(-1)}`])));
        const next=JSON.stringify(items);
        if(signature===next)return;
        signature=next;
        select.replaceChildren(...(items.length?items.map(([p,label])=>new Option(label,p)):[new Option("还没有已保存的成片","")]));
        select.value=items.some(([p])=>p===active)?active:(items.at(-1)?.[0]||"");
        play();
    };
    const interval=setInterval(refresh,1200);
    const removed=node.onRemoved;
    node.onRemoved=function(...args){
        clearInterval(interval);
        view.video.pause();
        view.video.removeAttribute("src");
        return removed?.apply(this,args);
    };
    refresh();
}
app.registerExtension({
    name:"H3.Unified.ReferenceAndPreview",
    nodeCreated(node){
        if(node.comfyClass===SOURCE)selectSource(node);
        if(node.comfyClass===RESULT)selectResult(node);
    }
});
