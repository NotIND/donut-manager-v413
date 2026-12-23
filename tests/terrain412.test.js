'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {BedrockWorld}=require('../src/bedrock-world');
const {networkId,adaptivePalette,translate,AIR,UNKNOWN}=require('../src/bedrock-palette');
const {worldSnapshot}=require('../src/world-view');
const {buildMesh,Renderer}=require('../public/viewer');
const {collect}=require('../src/view-bundle');
const {rows,bundle}=require('../scripts/view-fixture.cjs');
const {surface,fixtureBitmap}=require('../scripts/bench-view.cjs');

function bed(t){
 const c=new EventEmitter(),requests=[];
 c.queue=(name,p)=>requests.push(p);
 const w=new BedrockWorld(c,'1.26.60',()=>true,()=>adaptivePalette(rows,{},false));
 t.after(()=>w.dispose());
 c.emit('start_game',{runtime_entity_id:3n,player_position:{x:.5,y:65.62,z:.5},dimension:0});
 c.emit('spawn');
 const column=(x,z,args={})=>c.emit('level_chunk',{x,z,dimension:0,sub_chunk_count:1,payload:Buffer.from([9,1,3,1,2]),...args});
 return {c,w,requests,column};
}
function java(floor=63,roof=71){
 const p={x:-.5,y:64,z:.5,offset(x,y,z){return {x:p.x+x,y:p.y+y,z:p.z+z};}};
 const state=y=>y===floor?1:y===roof?2:0;
 const col={getBlockStateId:q=>state(q.y)};
 return {entity:{position:p,yaw:Math.PI/2,pitch:-.12},game:{minY:-64,height:384},
  world:{getColumn:()=>col},blockAt(q){return {name:rows[state(q.y)].name,stateId:state(q.y)};}};
}
const tile={x:0,y:0},f={vertices:[[0,0,0],[1,0,0],[1,0,1],[0,0,1]],t:tile,tint:[1,1,1],uv:[0,0,16,16],shade:1};
function geometry(frame,limit=48000){
 return buildMesh(frame,frame.palette.map((_,i)=>i<2?[]:[f]),tile,new Map(),limit);
}
function farLevels(m){
 const levels=new Set();
 for(let i=0;i<m.verts.length;i+=8)if(m.verts[i]>280)levels.add(m.verts[i+1]);
 return levels;
}
test('publisher preserves a complete 16-chunk square through a long delayed Bedrock teleport',t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:100});
 const {c,w,column}=bed(t),x=200,z=-175;
 c.emit('network_chunk_publisher_update',{coordinates:{x:x*16,y:65,z:z*16},radius:256});
 for(let i=-16;i<=16;i++)for(let j=-16;j<=16;j++)column(i+x,j+z);
 for(let i=17;i<200;i++)column(x+i,z);
 t.mock.timers.tick(14000);
 c.emit('move_player',{runtime_id:3n,mode:2,position:{x:x*16+.5,y:65.62,z:z*16+.5}});
 const view=w.snapshot(1,256);
 assert.deepEqual(view.coverage,{radius:16,columns:1089,total:1089});
 assert.equal(view.known,view.cells.length);assert.equal(view.far.extent,256);
 assert.equal(w.stagedBytes,0);assert.equal(w.columns.size,49);
 assert.equal(view.palette[view.far.ground[32]%4096],'stone');
 assert.equal(geometry(view).extent,256);
});
test('short Bedrock teleport across the old 17–32 chunk discard window retains the landing area',t=>{
 const {c,w,column}=bed(t);
 column(22,0);
 for(let i=-3;i<=3;i++)for(let j=-3;j<=3;j++)column(22+i,j);
 for(let i=0;i<200;i++)column(100+i,200);
 assert.ok(w.staged.size<=64&&w.stagedBytes<=2097152);
 c.emit('move_player',{runtime_id:3n,mode:2,position:{x:352.5,y:65.62,z:.5}});
 const frame=w.snapshot(1,256);
 assert.equal(frame.known,frame.cells.length);
 assert.equal(frame.coverage.columns,49);
});
test('Bedrock partial decode retains intact sections without calling the rest air',t=>{
 const {w,column}=bed(t);
 column(0,0,{sub_chunk_count:2,payload:Buffer.from([9,1,3,1,2,9])});
 const view=w.snapshot(4,16);
 assert.equal(view.decodeWarnings,1);assert.equal(view.palette[view.cells[(11*33+16)*33+16]],'stone');
 assert.equal(view.cells[(12*33+16)*33+16],1);
});
test('Bedrock mixed inline and advertised sections fill holes with bounded active requests',t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:12345});
 const {c,w,column,requests}=bed(t);
 for(let x=-2;x<=2;x++)for(let z=-2;z<=2;z++)column(x,z,{highest_subchunk_count:12});
 assert.equal(requests.length,0);
 const start=w.snapshot(0,32);assert.ok(start.missingSections>0);
 for(let n=0;n<4;n++)t.mock.timers.tick(170);
 assert.equal(requests.length,4);
 for(const p of requests){
  assert.ok(p.requests.length<=12);
  assert.ok(p.requests.every(v=>v.y!==-1));
  c.emit('subchunk',{dimension:0,origin:p.origin,entries:p.requests.map(v=>({dx:v.x,dy:v.y,dz:v.z,result:6}))});
 }
 assert.ok(w.snapshot(2,32).known>start.known);
 w.dispose();t.mock.timers.tick(10000);assert.equal(requests.length,4);
});
test('Bedrock hashed and indexed palette mismatches recover recognized states only',()=>{
 const hashed=adaptivePalette(rows,{},true),plain=adaptivePalette(rows,{},false);
 assert.equal(hashed(1).name,'stone');assert.equal(plain(networkId(rows[1])).name,'stone');
 assert.equal(plain(networkId(rows[0])),AIR);assert.equal(plain(12345),UNKNOWN);assert.equal(hashed(12345),UNKNOWN);
 assert.equal(translate({name:'minecraft:golden_rail'},{}).name,'powered_rail');
 assert.deepEqual(translate({name:'oak_double_slab'},{}),{name:'oak_slab',states:{type:'double'}});
});
test('Java wide view under a roof draws both floor and ceiling beyond 250 blocks',()=>{
 const view=worldSnapshot(java(),0,256);
 assert.equal(view.coverage.columns,1089);assert.equal(view.known,view.cells.length);
 assert.deepEqual(new Set(farLevels(geometry(view))),new Set([12,19]));
 for(const budget of [4096,12000,48000]){
  const mesh=geometry(view,budget);assert.ok(mesh.quads<=budget);
  assert.equal(mesh.extent,256);
 }
});
test('Java high farm finds ground 100 blocks below instead of showing a blue gap',()=>{
 const view=worldSnapshot(java(-36),0,256),mesh=geometry(view);
 assert.ok(farLevels(mesh).has(-87));assert.equal(mesh.extent,256);
 assert.ok(mesh.verts.every(Number.isFinite));
});
test('Java column count and distant geometry recover after delayed loading without a new login',()=>{
 const bot=java(),get=bot.world.getColumn;
 bot.world.getColumn=(x,z)=>x===-1&&z===0?get():null;
 const a=worldSnapshot(bot,0,256);
 assert.equal(a.coverage.columns,1);assert.equal(a.far.ground[0],0);
 assert.ok(a.known/a.cells.length<.07);assert.equal(geometry(a).extent,0);
 bot.world.getColumn=get;
 const b=worldSnapshot(bot,1,256);
 assert.equal(b.coverage.columns,1089);assert.equal(geometry(b).extent,256);
});
test('Bedrock material aliases use a real PNG and a later pack replaces an earlier preview',async t=>{
 const old=[global.document,global.createImageBitmap];
 t.after(()=>{[global.document,global.createImageBitmap]=old;});
 global.document={createElement:()=>({getContext:()=>surface(2048,2048)})};global.createImageBitmap=fixtureBitmap;
 const view=worldSnapshot(java(),1,16);view.edition='bedrock';view.palette[2]='stone_slab';
 const pack=await collect(bundle(),view);
 assert.equal(pack.substitutions,1);
 const path='textures/block/stone_slab.png';assert.ok(pack.png[path]);
 const ctx=surface(240,360);
 const renderer=new Renderer({clientWidth:240,clientHeight:360,getContext:name=>name==='2d'?ctx:null},new AbortController().signal);
 t.after(()=>renderer.dispose());
 const bad=structuredClone(pack);delete bad.png[path];
 await renderer.frame({...view,assets:bad,packKey:'partial'});assert.equal(renderer.assets.previewCount,1);
 await renderer.frame({...view,assets:pack,packKey:'ready'});assert.equal(renderer.assets.previewCount,0);
 assert.ok(new Set(new Uint32Array(ctx.data.buffer)).size>30);
});
test('a Java column unloading during a frame cannot blank the other 1088 columns',()=>{
 const bot=java(),get=bot.world.getColumn;
 bot.world.getColumn=(x,z)=>x===0&&z===0?{getBlockStateId(){throw Error('unloaded');}}:get();
 const view=worldSnapshot(bot,0,256);
 assert.equal(view.coverage.columns,1088);assert.equal(view.decodeWarnings,1);
 assert.ok(view.known>0&&view.known<view.cells.length);
 assert.equal(geometry(view).extent,256);
 bot.world.getColumn=get;
 assert.equal(worldSnapshot(bot,1,256).coverage.columns,1089);
});
test('both editions support 32-chunk textured geometry in a bounded 65 by 65 sample grid',t=>{
 const {c,w,column}=bed(t);w.guard={radius:32,passive:true};column(0,0);column(-32,0);column(32,0);
 for(const frame of [worldSnapshot(java(),0,512),w.snapshot(0,512)]){
  assert.equal(frame.far.width,65);assert.equal(frame.far.extent,512);assert.equal(frame.coverage.radius,32);
  const mesh=geometry(frame);assert.equal(mesh.extent,512);
  let end=false;for(let i=0;i<mesh.verts.length;i+=8)if(mesh.verts[i]>540)end=true;
  assert.ok(end);assert.ok(mesh.quads<=48000);
 }
 c.emit('change_dimension',{dimension:1,position:{x:0,y:64,z:0}});
 assert.equal(w.outerBytes,0);assert.equal(w.outer.size,0);
});
