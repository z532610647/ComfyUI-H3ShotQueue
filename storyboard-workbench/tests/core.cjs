const assert=require('node:assert/strict'),C=require('../dist/core.js');
assert.deepEqual(C.parseScript('镜号06-001\n第一段\n镜号06-002：第二段').map(s=>s.id),['06-001','06-002']);
assert.equal(C.parseScript('镜头001 同行正文')[0].text,'同行正文');
assert.equal(C.parseScript('普通文章\n第二行')[0].text,'普通文章\n第二行');
const pasted='第七场\n镜号07-005\n陆清辞\n【那我做任务图什么！】\n【情绪】大失所望，委屈抓狂\n镜号07-006\n系统\n【不被惩罚】\n镜号07-007\n陆清辞';
assert.equal(C.hasShotHeaders(pasted),true);
assert.deepEqual(C.parseScript(pasted).map(s=>s.id),['07-005','07-006','07-007']);
assert.ok(C.parseScript(pasted)[0].text.includes('【情绪】大失所望，委屈抓狂'));
assert.equal(C.hasShotHeaders('镜头再回到陆清辞'),false);
assert.equal(C.parseScript('镜号：07－008\n同一镜正文')[0].id,'07-008');
assert.deepEqual(C.move(['a','b','c'],'a','c'),['b','c','a']);
assert.equal(C.uniqueName([{id:'002'},{id:'003'}]),'004');
for(const path of ['../a','/x','C:/a','a\\b'])assert.throws(()=>C.safePath(path));
assert.equal(C.safePath('images/合法.png'),'images/合法.png');
let p={media:[{id:'a'}],voices:[],shots:[{uid:'1',id:'001',text:'原文',bindings:[{assetId:'a',role:'handdrawn'}],voices:[]}]};
assert.ok(C.issues(p).some(i=>i.message==='未绑定生成参考图'));
p.shots[0].bindings[0].role='end';assert.equal(C.issues(p).length,0);
p.shots[0].voices=['missing'];assert.ok(C.issues(p).some(i=>i.message==='人物音频映射缺失'));
console.log('核心校验通过：原文分镜、排序、命名、包路径、手绘隔离、声音映射。');
const batchShots=[
 {uid:'a',id:'001',scene:'05'},
 {uid:'b',id:'051',scene:'',text:'原文',bindings:[{assetId:'img'}]},
 {uid:'c',id:'017',scene:''},
];
const batchOptions={first:1,last:2,scene:'06',renumber:true,start:14,width:3,prefixScene:true};
const batch=C.batchShotNumbers(batchShots,batchOptions);
assert.deepEqual(batch.map(row=>[row.uid,row.scene,row.id]),[['b','06','06-014'],['c','06','06-015']]);
assert.equal(batchShots[1].id,'051');
assert.deepEqual(C.batchShotNumbers(batchShots,{...batchOptions,renumber:false}).map(row=>row.id),['051','017']);
assert.throws(()=>C.batchShotNumbers(batchShots,{...batchOptions,start:1,prefixScene:false}),/001 已被/);
assert.throws(()=>C.batchShotNumbers(batchShots,{...batchOptions,first:2,last:1}),/起止镜头/);
const picked=C.batchShotNumbers(batchShots,{...batchOptions,selected:new Set(['c','a'])});
assert.deepEqual(picked.map(row=>[row.uid,row.id]),[['a','06-014'],['c','06-015']]);
assert.throws(()=>C.batchShotNumbers(batchShots,{...batchOptions,selected:new Set(['a','c']),start:51,prefixScene:false}),/051 已被/);
