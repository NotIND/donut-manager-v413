'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{once,EventEmitter}=require('node:events');
const {setup,section:terrain}=require('../scripts/view-fixture.cjs');
const {surface,fixtureBitmap}=require('../scripts/bench-view.cjs');
const {BedrockWorld}=require('../src/bedrock-world');
const {Renderer}=require('../public/viewer');
const Health=require('../src/session-health');
function fixture(t){
 const app=setup();t.after(()=>app.close());
 const [j,b]=app.ids.map(id=>app.manager.sessions.get(id));
 return {app,j,b};
}
function column(c,x,z){
 c.emit('level_chunk',{x,z,dimension:0,sub_chunk_count:3,payload:Buffer.concat([terrain(x,3,z),terrain(x,4,z),terrain(x,5,z)])});
}
test('Bedrock observes genuine +/- 16 chunk data, including negative positions, and evicts old distant terrain',t=>{
 const {app,b}=fixture(t),world=b.worldView;
 column(b.client,-16,0);column(b.client,16,0);column(b.client,17,0);
 assert.equal(world.distant.size,2);
 const f=app.manager.playerView(b.id,256),far=f.far;
 assert.equal(far.range,256);assert.equal(far.width,65);assert.equal(far.extent,256);
 for(const x of [0,64])assert.equal(f.palette[far.heights[32*65+x]%4096],'gold_block');
 assert.equal(far.heights[0],0);assert.ok(world.distantBytes<=16*1024*1024);
 b.client.emit('update_block',{position:{x:256,y:73,z:0},block_runtime_id:1,layer:0});
 const updated=app.manager.playerView(b.id,256);assert.equal(updated.palette[updated.far.heights[32*65+64]%4096],'stone');
 b.client.emit('move_player',{runtime_id:1n,position:{x:255,y:65,z:0}});
 assert.ok(world.columns.has('16,0'));assert.ok(!world.distant.has('16,0'));
 b.client.emit('change_dimension',{dimension:1,position:{x:0,y:65,z:0}});
 assert.equal(world.distant.size,0);assert.equal(world.columns.size,0);assert.equal(world.distantBytes,0);
});
test('both editions deliver real textured geometry outside 250 blocks through the compressed API',async t=>{
 const {app,j,b}=fixture(t);column(b.client,0,-16);column(b.client,16,0);
 app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
 const root='http://127.0.0.1:'+app.server.address().port;
 const old=[global.document,global.createImageBitmap];
 global.document={createElement:()=>({getContext:()=>surface(2048,2048)})};global.createImageBitmap=fixtureBitmap;
 t.after(()=>{[global.document,global.createImageBitmap]=old;});
 for(const s of [j,b]){
  const result=await fetch(root+'/api/accounts/'+s.id+'/view?bundle=1&radius=256',{headers:{'x-dashboard-request':'1'}});
  assert.equal(result.status,200);assert.equal(result.headers.get('content-encoding'),'gzip');
  const f=await result.json();assert.equal(f.far.range,256);assert.equal(f.far.extent,256);assert.equal(f.n,65);
  assert.equal(f.cells.length,65*65*32);assert.ok(JSON.stringify(f).length<1024*1024);
  const screen=surface(320,180),renderer=new Renderer({clientWidth:320,clientHeight:180,getContext:k=>k==='2d'?screen:null},new AbortController().signal);
  await renderer.frame(f);
  assert.equal(renderer.detail.extent,256);assert.ok(renderer.detail.quads<=12000);
  let reached=false;
  for(let i=0;i<renderer.verts.length;i+=8)if(Math.abs(renderer.verts[i]-f.eye[0])>250||Math.abs(renderer.verts[i+2]-f.eye[2])>250){reached=true;break;}
  assert.ok(reached,'missing distant vertices');assert.ok(new Set(new Uint32Array(screen.data.buffer)).size>20);
  assert.equal(renderer.assets.previewCount,0);renderer.dispose();
 }
});
test('unknown land stays empty, and small requests keep the original frame size',t=>{
 const {app,b}=fixture(t);
 const f=app.manager.playerView(b.id,256);
 assert.ok(f.far.extent<64);assert.equal(f.far.heights.at(-1),0);
 for(const [r,n] of [[16,33],[24,49],[32,65],[999999,33]]){
  const close=app.manager.playerView(b.id,r);assert.equal(close.n,n);assert.equal(close.far,undefined);
 }
});
test('the wide camera temporarily asks Java for 16 chunks and restores the saved distance after expiry',t=>{
 const {app,j}=fixture(t),sent=[];
 j.client.setSettings=p=>sent.push(p.viewDistance);j.spawned=true;j.lastPacketAt=Date.now();
 app.manager.playerView(j.id,256);app.manager.playerView(j.id,256);assert.deepEqual(sent,[16]);
 assert.equal(app.manager.account(j.id).viewDistance,8);
 j.viewerUntil=0;Health.inspect(app.manager,j);assert.deepEqual(sent,[16,8]);
});
test('an explicit distant Bedrock request uses the correct chunk offset, never while closed or passive',t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
 const c=new EventEmitter(),sent=[];c.queue=(n,p)=>sent.push({n,p});
 const g={radius:16,passive:false,viewerRequest(){}};
 const w=new BedrockWorld(c,'1.26.60',()=>true,()=>()=>({name:'stone'}),g);
 t.after(()=>w.dispose());
 c.emit('start_game',{player_position:{x:.5,y:65.62,z:.5},dimension:0,runtime_entity_id:12n});
 c.emit('spawn');c.emit('level_chunk',{x:0,z:0,dimension:0,sub_chunk_count:0});
 c.emit('level_chunk',{x:-16,z:0,dimension:0,sub_chunk_count:0,highest_subchunk_count:20});
 t.mock.timers.tick(5000);assert.equal(sent.length,0);
 g.passive=true;w.snapshot(1,256);t.mock.timers.tick(2000);assert.equal(sent.length,0);
 g.passive=false;w.snapshot(2,16);t.mock.timers.tick(2000);assert.equal(sent.length,0);
 w.snapshot(3,256);t.mock.timers.tick(1);assert.equal(sent.length,1);
 assert.ok(sent[0].p.requests.every(o=>o.x===-16));assert.ok(sent[0].p.requests.length<=12);
});
