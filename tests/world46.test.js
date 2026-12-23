'use strict';
const assert=require('node:assert/strict'),test=require('node:test'),{EventEmitter,once}=require('node:events');
const {networkId,translate,palette,AIR,UNKNOWN}=require('../src/bedrock-palette');
const {BedrockWorld,section,idAt,slot,subRequest}=require('../src/bedrock-world');
const {worldSnapshot}=require('../src/world-view');
const {ViewBundles}=require('../src/view-bundle');
const fixtures=require('../scripts/view-fixture.cjs');
const {setup}=fixtures;
const rows=[{name:'air'},{name:'stone'},{name:'water'},{name:'oak_planks'}];
function zig(id){let z=((id<<1)^(id>>31))>>>0;const a=[];while(z>=128){a.push(128|(z&127));z>>>=7;}return [...a,z];}
const uni=(id,y=4,v=9)=>Buffer.from([v,1,...(v===9?[y&255]:[]),1,...zig(id)]);
function fake(t,hashed=false){
 const c=new EventEmitter(),packets=[];c.queue=(name,p)=>packets.push([name,p]);
 const world=new BedrockWorld(c,'1.26.60',()=>true,(_,h)=>palette(rows,{},h));
 t.after(()=>world.dispose());
 c.emit('start_game',{dimension:0,block_network_ids_are_hashes:hashed,player_position:{x:-.25,y:65.62,z:-.25},rotation:{x:0,z:0},runtime_entity_id:7n});
 const column=(payload,extra={})=>c.emit('level_chunk',{x:-1,z:-1,dimension:0,payload,sub_chunk_count:1,...extra});
 return {c,world,packets,column};
}
const at=(f,x=0,y=0,z=0)=>f.palette[f.cells[((12+y)*f.n+(f.n-1)/2+z)*f.n+(f.n-1)/2+x]];
test('hashed state IDs use canonical little-endian NBT for named states and typed properties',()=>{
 assert.equal(networkId(rows[0]),3690217760);assert.equal(networkId(rows[1]),2150698529);
 const a={lit:{type:'byte',value:1},age:{type:'int',value:5},axis:{type:'string',value:'x'}};
 assert.equal(networkId({name:'oak_log',states:a}),networkId({name:'minecraft:oak_log',states:{age:a.age,axis:a.axis,lit:a.lit}}));
 const fn=palette(rows,{},true);assert.equal(fn(-604749536),AIR);assert.equal(fn(1234),UNKNOWN);
});
test('Bedrock block mappings translate properties and preserve vanilla variants',()=>{
 assert.deepEqual(translate({name:'cocoa',states:{direction:{value:0},age:{value:2}}},{'minecraft:cocoa[age=2,direction=0]':'minecraft:cocoa[age=2,facing=south]'}),{name:'cocoa',states:{age:'2',facing:'south'}});
 assert.deepEqual(translate({name:'oak_log',states:{pillar_axis:{value:'x'}}},{}),{name:'oak_log',states:{axis:'x'}});
});
test('packed XZY word padding for all network palette widths',()=>{
 for(const bits of [1,2,3,4,5,6,8,16]){
  const n=Math.floor(32/bits),words=Buffer.alloc(Math.ceil(4096/n)*4),i=slot(13,11,14);
  words.writeUInt32LE((1<<((i%n)*bits))>>>0,Math.floor(i/n)*4);
  const buf=Buffer.concat([Buffer.from([9,1,255,bits*2+1]),words,Buffer.from([4,0,2])]);
  const r={buf,i:0},s=section(r,2);
  assert.equal(s.y,-1);assert.equal(idAt(s.base,i),1);assert.equal(idAt(s.base,i-1),0);assert.equal(r.i,buf.length);
 }
});
test('uniform hashed sections decode signed VarInts with negative world coordinates',t=>{
 const {world,column}=fake(t,true);column(uni(networkId(rows[1])));
 const f=world.snapshot(5,16);assert.equal(at(f),'stone');assert.equal(at(f,1),'unknown');assert.equal(f.yaw,Math.PI);
 assert.equal(f.edition,'bedrock');assert.equal(f.protocol,'1.26.60');assert.equal(f.version,'1.21.11');
});
test('v8 bottom sections, liquids and live block events honor their layers',t=>{
 const {world,column,c}=fake(t);
 c.emit('move_player',{runtime_id:7n,position:{x:-.25,y:-62.38,z:-.25},pitch:-15,yaw:180});
 column(Buffer.from([8,2,1,0,1,4]));
 assert.equal(at(world.snapshot(0,16)),'water');
 const position={x:-1,y:-64,z:-1};
 c.emit('update_block',{position,block_runtime_id:1,layer:0});
 assert.equal(at(world.snapshot(10,16)),'stone');
 c.emit('update_subchunk_blocks',{blocks:[{position,runtime_id:3}]});
 const f=world.snapshot(12,16);assert.equal(at(f),'oak_planks');assert.equal(f.yaw,0);assert.ok(f.pitch>0);
});
test('late events, invalid palettes and cross-dimension packets cannot poison an existing section',t=>{
 const {world,c,column}=fake(t);column(uni(1));
 for(const buf of [[9],[8,9],[8,1,15],[9,1,4,1,255,255,255,255,255],[9,1,4,0]])column(Buffer.from(buf));
 assert.equal(world.malformed,5);assert.equal(at(world.snapshot(5,16)),'stone');
 c.emit('move_player',{runtime_id:9n,position:{x:100,y:65,z:100}});
 assert.equal(at(world.snapshot(7,16)),'stone');
 c.emit('change_dimension',{dimension:1,position:{x:-.25,y:65.62,z:-.25}});column(uni(1));
 assert.throws(()=>world.snapshot(7,16),/chunks/);
 world.dispose();assert.equal(c.listenerCount('level_chunk'),0);
});
test('request-mode columns request compact relative offsets only once and accept replies',t=>{
 const {world,c,column,packets}=fake(t);
 column(Buffer.alloc(0),{sub_chunk_count:0,highest_subchunk_count:8});c.emit('spawn');world.snapshot(0,16);world.request();world.request();
 assert.equal(packets.length,1);const [name,p]=packets[0];
 assert.equal(name,'subchunk_request');assert.ok(p.requests.some(o=>o.x===0&&o.y===0&&o.z===0));
 assert.deepEqual(p.origin,{x:-1,y:4,z:-1});
 c.emit('subchunk',{dimension:0,origin:p.origin,entries:[{dx:0,dy:0,dz:0,result:'success',payload:uni(3)},{dx:0,dy:-1,dz:0,result:'success_all_air'}]});
 const frame=world.snapshot(6,16);assert.equal(at(frame),'oak_planks');assert.equal(at(frame,0,-1),'air');
 const old=subRequest('1.21.130',0,p.origin,[[1,-1,1]]);assert.equal(old.requests[0].dy,-1);
});
test('known column memory is bounded and cleared on teleport',t=>{
 const {world,c,column}=fake(t);
 for(let x=-11;x<10;x++)for(let z=-11;z<10;z++)column(uni(1),{x,z});
 assert.equal(world.columns.size,49);
 c.emit('move_player',{runtime_id:7n,position:{x:5000,y:64,z:0}});assert.equal(world.columns.size,0);
});
test('Java uses native column IDs once per state and keeps unavailable chunks unknown',()=>{
 let reads=0;
 const p={x:0,y:64,z:0,offset:(x,y,z)=>({x,y:y+64,z})};
 const bot={entity:{position:p,yaw:0,pitch:0},world:{getColumn:(x,z)=>x||z?null:{getBlockStateId:q=>q.y<64?1:0}},
  blockAt(q){reads++;return {name:q.y<64?'stone':'air'};}};
 const f=worldSnapshot(bot,2,32);
 assert.equal(reads,2);assert.equal(at(f,0,-1),'stone');assert.equal(at(f,-1),'unknown');
});
test('Java and Bedrock snapshots match at all three viewer ranges and isolate caches',t=>{
 const app=setup();t.after(()=>app.close());
 for(const r of [16,24,32]){
  const [a,b]=app.ids.map(id=>app.manager.playerView(id,r));
  assert.deepEqual(a.cells,b.cells);assert.deepEqual(a.palette,b.palette);assert.deepEqual(a.eye,b.eye);
  assert.equal(a.known,a.cells.length);assert.equal(b.known,b.cells.length);
 }
});
test('single authenticated dashboard API shape supplies compressed textures and a reusable palette key',async t=>{
 const app=setup();t.after(()=>app.close());app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
 for(const id of app.ids){
  const url='http://127.0.0.1:'+app.server.address().port+'/api/accounts/'+id+'/view?bundle=1&radius=16';
  const opt={headers:{'x-dashboard-request':'1'}};
  assert.equal((await fetch(url)).status,403);
  const response=await fetch(url,opt);assert.equal(response.headers.get('content-encoding'),'gzip');
  const frame=await response.json();assert.equal(Object.keys(frame.assets.png).length,15);
  assert.ok(frame.assets.json['models/block/cube_all.json']);assert.ok(frame.assets.png['textures/block/stone.png']);
  assert.ok(!frame.assets.png['textures/block/missing.png']);
  const again=await (await fetch(url+'&have='+frame.packKey,opt)).json();
  assert.equal(again.assets,undefined);assert.equal(again.packKey,frame.packKey);
 }
});
test('cold asset fetch never holds terrain behind a full archive download',async t=>{
 const app=setup();t.after(()=>app.close());const frame=app.manager.playerView(app.ids[0]);
 const source={loaded:new Map(),pending:new Map(),get(v){const p=new Promise(()=>{});this.pending.set(v,p);return p;}};
 const packs=new ViewBundles(source);
 const cold=await packs.frame(frame);assert.equal(cold.preparing,true);assert.equal(cold.assets,undefined);
 source.loaded.set(frame.version,fixtures.bundle());assert.ok((await packs.frame(frame)).assets);
});
test('dashboard opens both views, expands the range, resets camera and aborts on close',async t=>{
 const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
 const {surface,fixtureBitmap}=require('../scripts/bench-view.cjs');
 const app=setup();t.after(()=>app.close());app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
 const host='http://127.0.0.1:'+app.server.address().port;
 const root=path.join(__dirname,'../public');
 const ui=fs.readFileSync(path.join(root,'app.js'),'utf8').split('let viewId=')[1].split('// Dedicated dashboard views;')[0];
 const elements=new Map(),screen=surface(320,180),jobs=[];
 function get(id){
  if(!elements.has(id))elements.set(id,{classList:{add(){},remove(){}},addEventListener(k,v){this[k]=v;},showModal(){this.open=true;}});
  return elements.get(id);
 }
 Object.assign(get('worldCanvas'),{clientWidth:320,clientHeight:180,getContext:name=>name==='2d'?screen:null});
 get('viewRange').value='24';
 const ctx=vm.createContext({$:get,window:{addEventListener(){}},document:{createElement:()=>({getContext:()=>surface(2048,2048)})},
  createImageBitmap:fixtureBitmap,Blob,atob,AbortController,AbortSignal,performance,requestAnimationFrame:setImmediate,
  account:id=>app.manager.account(id),url:(id,act)=>'/accounts/'+id+'/'+act,
  fetch:(url,opt)=>fetch(host+url,opt),setTimeout:fn=>{jobs.push(fn);return fn;},clearTimeout:fn=>{const i=jobs.indexOf(fn);if(i>=0)jobs.splice(i,1);}});
 vm.runInContext(fs.readFileSync(path.join(root,'viewer.js'),'utf8'),ctx);
 vm.runInContext('let viewId='+ui,ctx);
 for(const id of app.ids){
  ctx.openPlayerView(id);
  for(let i=0;i<150&&!jobs.length;i++)await new Promise(r=>setTimeout(r,10));
  assert.match(get('viewStatus').textContent,/Vanilla textures · 16 blocks/);
  assert.match(get('viewTime').textContent,/First frame/);
  assert.ok(new Set(new Uint32Array(screen.data.buffer)).size>100);
  await jobs.shift()();assert.match(get('viewStatus').textContent,/24 blocks/);
  get('resetView').click();
  get('viewDialog').open=false;get('viewDialog').close();
  assert.equal(jobs.length,0);assert.equal(vm.runInContext('worldRenderer',ctx),null);
 }
});
test('lost Bedrock section requests retry under active demand, stop at three and accept late replies',t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:150000});
 const {world,c,column,packets}=fake(t);c.emit('spawn');column(Buffer.alloc(0),{sub_chunk_count:0,highest_subchunk_count:8});
 function request(){world.snapshot(1,16);t.mock.timers.tick(1);}
 request();assert.equal(packets.length,1);
 for(const wait of [3100,9100,16000,20000]){t.mock.timers.tick(wait);request();}
 assert.equal(packets.length,3);
 c.emit('subchunk',{dimension:0,origin:packets[0][1].origin,entries:[{dx:0,dy:0,dz:0,result:'success',payload:uni(3)}]});
 assert.equal(at(world.snapshot(2,16)),'oak_planks');
});
test('early Bedrock chunks follow the player through a teleport and cannot leak across dimensions',t=>{
 const {world,c,column}=fake(t);
 column(uni(1),{x:100,z:100});assert.equal(world.staged.size,1);
 c.emit('move_player',{runtime_id:7n,mode:'teleport',position:{x:1601,y:65.62,z:1601}});
 assert.equal(at(world.snapshot(0,16)),'stone');assert.equal(world.stagedBytes,0);
 for(let n=0;n<105;n++)column(uni(3),{x:n+400,z:400});
 assert.equal(world.staged.size,64);
 c.emit('change_dimension',{dimension:1,position:{x:6400,y:65.62,z:6400}});
 assert.equal(world.staged.size,0);assert.equal(world.columns.size,0);
});
