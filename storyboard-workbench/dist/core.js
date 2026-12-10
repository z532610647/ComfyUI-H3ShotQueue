(function(root){
 'use strict';
 const ROLES={frame:'自动 · 单图首帧，多图按说明',start:'首帧 · 明确指定',transition:'过程 · 明确指定',end:'尾帧 · 明确指定',composition:'仅取景构图 · 不指定首帧',identity:'人物外观',prop:'道具',environment:'场景',handdrawn:'手绘 · 仅供阅读'};
 function effectiveRole(shot,binding){if(binding.role==='composition')return 'frame';if(binding.role==='frame'&&shot.bindings.filter(b=>b.role!=='handdrawn').length===1)return 'start';return binding.role;}
 function hasShotHeaders(text){return /^\s*(?:镜号|镜头|分镜|镜)\s*[:：]?\s*[0-9]+(?:[-－][0-9]+)*(?:\s*[:：.、]\s*|\s+|$)/m.test(String(text));}
 function parseScript(text){
  const out=[];let shot=null;
  for(const line of String(text).split(/\r?\n/)){
   const m=line.match(/^\s*(?:镜号|镜头|分镜|镜)\s*[:：]?\s*([0-9]+(?:[-－][0-9]+)*)(?:\s*[:：.、]\s*|\s+|$)(.*)$/);
   if(m){shot={id:m[1].replaceAll('－','-'),text:m[2]||''};out.push(shot);}
   else if(shot)shot.text+=(shot.text?'\n':'')+line;
  }
  return out.length?out:[{id:'001',text:String(text)}];
 }
 const GENERATION_MODES={auto:'自动判断',long:'一镜到底 · 分段续接',single:'单段直出 · 完整对白'};
 const SINGLE_LIMIT=243/24;
 function generationMode(value){return Object.hasOwn(GENERATION_MODES,value)?value:'auto';}
 function route(shot){const mode=generationMode(shot.generation_mode);return mode==='auto'?(Number(shot.duration_seconds)>10?'long':'single'):mode;}
 function routeLabel(shot){return route(shot)==='single'?'单段直出':GENERATION_MODES.long;}
 function routingWarning(shot){return generationMode(shot.generation_mode)==='single'&&Number(shot.duration_seconds)>SINGLE_LIMIT?'单段直出最多 10.125 秒；请缩短时长或改用分段。':'';}
 function estimateDuration(text){const m=String(text).match(/(?:^|\n)\s*(?:[（(]?\s*\d+(?:\.\d+)?\s*(?:秒|s)(?=\s|[）)：:，,。]|$)|(?:预估时长|镜头时长|时长|秒数)\s*[:：=]?\s*\d+(?:\.\d+)?\s*(?:秒|s)(?![a-z]))/i);const n=m?Number(m[0].match(/\d+(?:\.\d+)?/)[0]):0;return n>=1&&n<=149?n:8;}
 function isReference(binding){return ['identity','prop','environment','handdrawn'].includes(binding.role);}
 function orderedBindings(bindings){
  const frames = bindings.filter(binding => !isReference(binding));
  const references = bindings.filter(isReference);
  return [...frames, ...references];
 }
 function move(list,from,to){const out=[...list];const i=out.indexOf(from),j=out.indexOf(to);if(i<0||j<0||i===j)return out;out.splice(i,1);out.splice(j,0,from);return out;}
 function batchShotNumbers(shots, {first,last,selected,scene,renumber,start,width,prefixScene}){
  if(!selected&&(!Number.isInteger(first)||!Number.isInteger(last)||first<0||last<first||last>=shots.length))
   throw Error('请选择有效的起止镜头');
  const targets=selected?shots.filter(shot=>selected.has(shot.uid)):shots.slice(first,last+1);
  if(!targets.length)throw Error('请勾选要修改的镜头');
  const count=targets.length;
  const sceneName=scene.trim();
  if(renumber&&(!Number.isSafeInteger(start)||start<1||!Number.isSafeInteger(start+count-1)))
   throw Error('起始镜号须为正整数');
  if(renumber&&(!Number.isInteger(width)||width<1||width>6))throw Error('补零位数须为 1–6');
  if(renumber&&prefixScene&&!sceneName)throw Error('请填写要用于镜号前缀的场次');
  const targetIds=new Set(targets.map(shot=>shot.uid));
  const used=new Set(renumber?shots.filter(shot=>!targetIds.has(shot.uid)).map(shot=>shot.id.trim()):[]);
  return targets.map((shot,i)=>{
   const nextScene=sceneName||shot.scene;
   const id=renumber?(prefixScene?sceneName+'-':'')+String(start+i).padStart(width,'0'):shot.id;
   if(used.has(id))throw Error('镜号 '+id+' 已被范围外的镜头使用，请调整编号或范围');
   return {uid:shot.uid,oldId:shot.id,oldScene:shot.scene,id,scene:nextScene};
  });
 }
 function uniqueName(shots,prefix=''){let n=shots.length+1;while(shots.some(s=>s.id===prefix+String(n).padStart(3,'0')))n++;return prefix+String(n).padStart(3,'0');}
 function issues(project){const out=[],seen=new Set();for(const s of project.shots){if(!s.id.trim()||seen.has(s.id.trim()))out.push({uid:s.uid,message:'镜号为空或重复'});seen.add(s.id.trim());if(!s.text.trim())out.push({uid:s.uid,message:'未填写分镜原文'});const warning=routingWarning(s);if(warning)out.push({uid:s.uid,message:warning});const images=s.bindings.filter(b=>b.role!=='handdrawn');if(!images.length)out.push({uid:s.uid,message:'未绑定生成参考图'});if(images.length>7)out.push({uid:s.uid,message:'生成参考图超过7张'});for(const b of s.bindings)if(!project.media.some(a=>a.id===b.assetId))out.push({uid:s.uid,message:'引用的原图不存在'});for(const v of s.voices)if(!project.voices.some(a=>a.id===v))out.push({uid:s.uid,message:'人物音频映射缺失'});for(const [field,kind] of [['dialogue','audio'],['camera_video','video']])for(const ref of s[field]||[])if(!project.media.some(a=>a.id===ref.assetId&&a.kind===kind))out.push({uid:s.uid,message:'参考音频或视频缺失'});}return out;}
 function safePath(path){if(typeof path!=='string'||!path||path.startsWith('/')||path.includes('\\')||path.includes(':')||path.split('/').includes('..'))throw Error('包内路径不安全');return path;}
 const api={ROLES,effectiveRole,GENERATION_MODES,generationMode,route,routeLabel,routingWarning,estimateDuration,hasShotHeaders,parseScript,isReference,orderedBindings,move,batchShotNumbers,uniqueName,issues,safePath};if(typeof module!=='undefined')module.exports=api;root.ManuscriptCore=api;
})(typeof globalThis!=='undefined'?globalThis:this);
