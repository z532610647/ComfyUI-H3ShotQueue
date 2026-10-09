import fs from 'node:fs/promises';
import assert from 'node:assert/strict';

const calls = [];
let fallback = 0;
const shots = Array.from({ length: 4 }, (_, i) => ({name:`测试镜头 ${i + 1}`,prompt:`prompt ${i}`,filename_prefix:`shot_${i}`,images:['hero.png'],duration_seconds:3}));
globalThis.document={createElement:tag=>({tagName:tag,dataset:{},style:{},children:[],get options(){return this.children;},append(child){this.children.push(child);},replaceChildren(){this.children=[];},addEventListener(){},removeAttribute(name){delete this[name];}})};
function descendants(root) { return [root,...root.children.flatMap(descendants)]; }
class Node {
    id = 136;
    widgets = [{name:'shots_json',value:JSON.stringify(shots)},{name:'shot_index',value:3}];
    addWidget(type,name,value,callback,options) { const w={type,name,value,callback,options};this.widgets.push(w);return w; }
    addDOMWidget(name,type,root,options) { return this.addWidget(type,name,root,null,options); }
    setDirtyCanvas() {}
}
const node = new Node();
globalThis.alert = value => { throw new Error(value); };
globalThis.__app = {
    registerExtension(extension) { this.extension=extension; },
    graph: {getNodeById(id) { return id===136 ? node : null; }},
    async graphToPrompt() { return graph; }
};
globalThis.__api = {
    clientId:'test', async queuePrompt() { fallback++; return {prompt_id:'ordinary'}; },
    async fetchApi(path, options) {
        if(path.endsWith('/assets')) return {ok:true,json:async()=>({images:['hero.png'],audios:[]})};
        if(path.endsWith('/start')) {
            calls.push(JSON.parse(options.body));
            return {ok:true,json:async()=>({run_id:'run',prompt_id:'real-first-id',number:0,node_errors:{}})};
        }
        return {ok:true,json:async()=>({id:'run',node_id:'136',phase:'complete',index:3,total:4,shot_name:'测试镜头 4',completed:shots})};
    }
};
const graph={output:{'136':{class_type:'H3ShotQueueReferenceToVideo',inputs:{shots_json:JSON.stringify(shots),shot_index:3}}},workflow:{nodes:[]}};
let source=await fs.readFile(new URL('../web/shot_queue.js',import.meta.url),'utf8');
source=source.replace(/import \{ app \}[^\n]+/, 'const app=globalThis.__app;').replace(/import \{ api \}[^\n]+/,'const api=globalThis.__api;');
await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
await __app.extension.beforeRegisterNodeDef(Node,{name:'H3ShotQueueReferenceToVideo'});
node.onNodeCreated(); await new Promise(resolve=>setImmediate(resolve));
assert.match(node.title,/4\/4.*测试镜头 4/);
const checkbox=descendants(node._h3Editor).find(e=>e.type==='checkbox');
checkbox.checked=false;checkbox.onchange();node._h3Editor.onchange({target:checkbox});
assert.equal(JSON.parse(node.widgets[0].value)[3].images_enabled[0],false);
assert.equal(JSON.parse(node.widgets[0].value)[3].images[0],'hero.png');
const text=descendants(node._h3Editor).find(e=>e.tagName==='textarea');
text.value='edited inline';node._h3Editor.oninput({target:text});
assert.equal(JSON.parse(node.widgets[0].value)[3].prompt,'edited inline');
const duration=descendants(node._h3Editor).find(e=>e.dataset?.role==='shot-duration');
duration.value='7';node._h3Editor.oninput({target:duration});
assert.equal(JSON.parse(node.widgets[0].value)[3].duration_seconds,7);
descendants(node._h3Editor).find(e=>e.textContent==='添加镜头').onclick();
assert.equal(JSON.parse(node.widgets[0].value).length,5);
descendants(node._h3Editor).find(e=>e.textContent==='删除当前镜头').onclick();
assert.equal(JSON.parse(node.widgets[0].value).length,4);
assert.equal(JSON.parse(node.widgets[0].value)[3].prompt,'edited inline');
await __app.extension.setup();
const result=await __api.queuePrompt(0,graph);
assert.equal(result.prompt_id,'real-first-id');
assert.equal(calls[0].start_index,0);
assert.equal(calls[0].prompt['136'].inputs.shot_index,3); // snapshot remains unchanged
await node._h3ContinueDOM.onclick();
assert.equal(calls[1].start_index,3);
await __api.queuePrompt(0,{output:{'1':{class_type:'OtherNode'}}});
assert.equal(fallback,1);
await assert.rejects(()=>__api.queuePrompt(0,graph,{partialExecutionTargets:['136']}));
function chooseShot(index){const select=descendants(node._h3Editor).find(e=>e.dataset?.role==='shot-selector');select.value=String(index);select.oninput();select.onchange();}
chooseShot(1);
assert.equal(node.widgets.find(w=>w.name==='shot_index').value,1);
assert.match(node._h3ContinueDOM.textContent,/2\/4.*生成到最后/);
await node._h3ContinueDOM.onclick();
assert.equal(calls.at(-1).start_index,1);
chooseShot(0);
assert.match(node._h3ContinueDOM.textContent,/1\/4.*生成到最后/);
await node._h3ContinueDOM.onclick();
assert.equal(calls.at(-1).start_index,0);
chooseShot(2);chooseShot(1);
assert.match(node._h3ContinueDOM.textContent,/2\/4.*生成到最后/);
assert.equal(node.widgets.some(w=>w.name==='编辑 / 继续起点'),false);
console.log('PASS: visible selection, full-run routing, actual prompt ID, explicit continuation, ordinary fallback, partial-run guard, selection update');
const button = text => descendants(node._h3Editor).find(e=>e.textContent===text);
while(JSON.parse(node.widgets[0].value).length) button('删除当前镜头').onclick();
assert.deepEqual(JSON.parse(node.widgets[0].value),[]);
assert.match(node.title,/暂无镜头/);
await assert.rejects(()=>__api.queuePrompt(0,graph),/没有可运行的镜头/);
button('添加镜头').onclick();
assert.equal(JSON.parse(node.widgets[0].value)[0].name,'镜头 1');
button('添加镜头').onclick();button('添加镜头').onclick();
node._h3SelectInline(0);button('删除当前镜头').onclick();
assert.deepEqual(JSON.parse(node.widgets[0].value).map(s=>s.name),['镜头 1','镜头 2']);
// A user-edited name, including one resembling a default name, stays intact.
const nameField=descendants(node._h3Editor).find(e=>e.dataset?.role==='shot-name');
nameField.value='镜头 99';nameField.oninput();node._h3Editor.oninput({target:nameField});
button('下移').onclick();
assert.equal(JSON.parse(node.widgets[0].value)[1].name,'镜头 99');
console.log('PASS: delete last shot, block empty run, add back shot 1, renumber defaults, preserve explicit custom names');

chooseShot(1);await node._h3SingleDOM.onclick();
assert.equal(calls.at(-1).mode,'single');assert.equal(calls.at(-1).start_index,1);
assert.equal(node.widgets.some(w=>w.name==='查看队列状态'||w.name==='当前镜头保存后停止'),false);
assert.ok(node._h3StatusDOM.textContent);
console.log('PASS: single-shot request, automatic status, obsolete buttons removed');


node.widgets.push({name:'width',value:1344},{name:'height',value:768});
assert.equal(descendants(node._h3Editor).some(e=>e.dataset?.role==='resolution-status'),false);
node._h3ResolutionUpdate();assert.equal(node.widgets.find(w=>w.name==='width').value,1344);
const upstream={type:'ResolutionSelector',widgets:[{name:'aspect_ratio',value:'16:9 (Widescreen)'},{name:'megapixels',value:1.2},{name:'multiple',value:32}]};
node.inputs=[{name:'width',link:1},{name:'height',link:2}];
node.graph={links:{1:{origin_id:115,origin_slot:0},2:{origin_id:115,origin_slot:1}},getNodeById:()=>upstream};
node._h3ResolutionUpdate();assert.equal(node.widgets.find(w=>w.name==='width').value,1504);assert.equal(node.widgets.find(w=>w.name==='height').value,832);
upstream.widgets[0].value='9:16 (Portrait Widescreen)';node._h3ResolutionUpdate();
assert.equal(node.widgets.find(w=>w.name==='height').value,1504);
assert.equal(node.widgets.find(w=>w.name==='width').value,832);

assert.equal(descendants(node._h3Editor).filter(e=>e.type==='number'&&!['shot-duration','panel-height'].includes(e.dataset?.role)).length,0);
node.onRemoved();
console.log('PASS: existing width/height sync upstream changes; no duplicate resolution display');
node._h3SelectInline(0);
const originalPrompt=descendants(node._h3Editor).find(e=>e.tagName==='textarea');
originalPrompt.value='复制当前提示词';node._h3Editor.oninput({target:originalPrompt});
const imageChoice=descendants(node._h3Editor).find(e=>e.dataset?.asset==='hero.png');
imageChoice.checked=true;imageChoice.onchange();
button('添加镜头').onclick();
let cloned=JSON.parse(node.widgets[0].value);
assert.equal(cloned.at(-1).prompt,'复制当前提示词');
assert.deepEqual(cloned.at(-1).images,cloned[0].images);
const cloneChoice=descendants(node._h3Editor).find(e=>e.dataset?.asset==='hero.png');
cloneChoice.checked=false;cloneChoice.onchange();
cloned=JSON.parse(node.widgets[0].value);
assert.equal(cloned[0].images_enabled[0],true);
assert.equal(cloned.at(-1).images_enabled[0],false);
const lastIndex=node.widgets.find(w=>w.name==='shot_index').value;
button('上一镜').onclick();assert.equal(node.widgets.find(w=>w.name==='shot_index').value,lastIndex-1);
button('下一镜').onclick();assert.equal(node.widgets.find(w=>w.name==='shot_index').value,lastIndex);
assert.equal(node.properties.h3_asset_library.images.filter(p=>p==='hero.png').length,1);
console.log('PASS: clone current prompt and attachments, independent assignments, previous/next, shared-library path dedup');
// Imported historical slots must not override the next click order.
node.widgets[0].value=JSON.stringify([{name:'排序测试',prompt:'keep prompt',images:['a.png','b.png','c.png'],images_enabled:[false,false,false]}]);
node.properties.h3_asset_library={images:['a.png','b.png','c.png'],audios:[]};
node.onConfigure();await new Promise(resolve=>setImmediate(resolve));
function selectImage(path,enabled){const box=descendants(node._h3Editor).find(e=>e.dataset?.asset===path);box.checked=enabled;box.onchange();}
function activeOrder(){const shot=JSON.parse(node.widgets[0].value)[0];return shot.images.filter((v,i)=>v&&shot.images_enabled?.[i]!==false);}
selectImage('c.png',true);selectImage('a.png',true);selectImage('b.png',true);
assert.deepEqual(activeOrder(),['c.png','a.png','b.png']);
selectImage('c.png',false);selectImage('c.png',true);
assert.deepEqual(activeOrder(),['a.png','b.png','c.png']);
node.onConfigure();await new Promise(resolve=>setImmediate(resolve));
assert.deepEqual(activeOrder(),['a.png','b.png','c.png']);
assert.equal(JSON.parse(node.widgets[0].value)[0].prompt,'keep prompt');
node.onRemoved();
console.log('PASS: click order overrides imported/upload slots; reselect appends; order survives reload; prompt preserved');
// Clearing one shared library removes all shot references without affecting the other.
const clearFixture=[
    {name:'镜头 1',prompt:'保留第一镜提示词',duration_seconds:5,images:['a.png','b.png'],images_enabled:[true,false],audios:['voice.wav']},
    {name:'镜头 2',prompt:'保留第二镜提示词',duration_seconds:7,images:['b.png'],audios:['voice.wav','voice2.wav']}
];
function loadClearFixture(){
    node.widgets[0].value=JSON.stringify(clearFixture);
    node.properties.h3_asset_library={images:['a.png','b.png','unused.png'],audios:['voice.wav','voice2.wav','unused.wav']};
    node.onConfigure();
    return new Promise(resolve=>setImmediate(resolve));
}
function clearButton(role){return descendants(node._h3Editor).find(e=>e.dataset?.role===role);}
await loadClearFixture();
clearButton('clear-images').onclick();
let cleared=JSON.parse(node.widgets[0].value);
assert.deepEqual(node.properties.h3_asset_library.images,[]);
assert.ok(cleared.every(s=>s.images.length===0&&s.images_enabled.length===0));
assert.deepEqual(cleared.map(s=>s.audios),clearFixture.map(s=>s.audios));
assert.equal(clearButton('clear-images').disabled,true);
node.onConfigure();await new Promise(resolve=>setImmediate(resolve));
assert.deepEqual(node.properties.h3_asset_library.images,[]);
clearButton('clear-audios').onclick();
cleared=JSON.parse(node.widgets[0].value);
assert.ok(cleared.every(s=>s.audios.length===0));
assert.deepEqual(cleared.map(s=>[s.name,s.prompt,s.duration_seconds]),clearFixture.map(s=>[s.name,s.prompt,s.duration_seconds]));
assert.equal(clearButton('clear-all-assets').disabled,true);
await loadClearFixture();
clearButton('clear-all-assets').onclick();
cleared=JSON.parse(node.widgets[0].value);
assert.deepEqual(node.properties.h3_asset_library,{images:[],audios:[]});
assert.ok(cleared.every(s=>s.images.length===0&&s.audios.length===0));
node.onRemoved();
console.log('PASS: clear shared images/audio separately or together; all-shot references cleared; reload stays empty; prompts/durations retained');
