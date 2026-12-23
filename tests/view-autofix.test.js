'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const {buildMesh,Renderer}=require('../public/viewer');
const {ViewBundles,collect}=require('../src/view-bundle');
const {surface,fixtureBitmap}=require('../scripts/bench-view.cjs');
const {bundle}=require('../scripts/view-fixture.cjs');
const TILE={x:0,y:0};
const quad={vertices:[[0,0,0],[1,0,0],[1,1,0],[0,1,0]],uv:[0,0,16,16],t:TILE,tint:[1,1,1],shade:1};
function scene(radius=16,dense=true,edition='bedrock'){
 const n=2*radius+1,h=32;
 const cells=new Array(n*n*h).fill(0);
 for(let y=0;y<h;y++)if(dense?y%3===0:y===12)cells.fill(2,n*n*y,n*n*(y+1));
 return {edition,n,h,cells,palette:['air','unknown','stone'],states:[{},{},{}],known:cells.length,version:'1.21.11',
  eye:[radius+.5,13.7,radius+.5],pitch:-.22,yaw:0,entities:[]};
}
async function assets(dense){
 const a=await collect(bundle(),scene());
 if(dense){
  // Five inset pieces make 30 uncullable quads per farm block. Eleven
  // populated layers at 16 blocks exceed the previous 250,000-quad ceiling.
  const faces=Object.fromEntries(['up','down','north','south','east','west'].map(k=>[k,{texture:'#all'}]));
  a.json['models/block/stone.json'].elements=Array.from({length:5},(_,i)=>({from:[i*3,0,0],to:[i*3+2,15,16],faces}));
 }
 return a;
}
test('dense 16, 24 and 32 block scenes fit both budgets without modifying cells or camera',()=>{
 for(const radius of [16,24,32]){
  const f=scene(radius),before=f.cells.slice();
  f.entities=Array.from({length:128},(_,i)=>({name:i%2?'zombie':'creeper',pos:[radius+.3,13,radius+1],width:.5,height:1.8}));
  const tiles=new Map([['zombie',TILE],['creeper',TILE]]);
  for(const budget of [4096,12000,48000]){
   const out=buildMesh(f,[[],[],Array(30).fill(quad)],TILE,tiles,budget);
   assert.ok(out.total>250000);assert.ok(out.quads>0&&out.quads<=budget);
   assert.equal(out.verts.byteLength,out.quads*192);assert.ok(out.verts.buffer.byteLength<=budget*192);
   assert.ok(out.reduced&&out.range>0&&out.range<radius);assert.ok(out.verts.every(Number.isFinite));
  }
  assert.deepEqual(f.cells,before);assert.deepEqual(f.eye,[radius+.5,13.7,radius+.5]);
 }
});
test('the nearest textured blocks in all directions survive a heavy scene, then full range returns',()=>{
 const f=scene(16);const models=[[],[],Array(30).fill(quad)];
 const m=buildMesh(f,models,TILE,new Map(),4096);assert.equal(m.total,359370);
 const blocks=new Set();
 for(let i=0;i<m.verts.length;i+=48)blocks.add([m.verts[i],m.verts[i+1],m.verts[i+2]].join(','));
 for(const [x,z] of [[0,0],[1,0],[-1,0],[0,1],[0,-1]])assert.ok(blocks.has([16+x,12,16+z].join(',')));
 assert.ok(!blocks.has('0,0,0'));
 const restored=buildMesh(scene(16,false),[[],[],[quad]],TILE,new Map(),4096);
 assert.equal(restored.range,16);assert.equal(restored.reduced,false);assert.equal(restored.quads,1089);
});
test('transparent neighbours and fully hidden interiors still cull faces before budgeting',()=>{
 const f=scene();
 const faces=[[0,1,0],[0,-1,0],[1,0,0],[-1,0,0],[0,0,1],[0,0,-1]].map(cull=>({...quad,cull}));
 f.cells.fill(2);
 for(const name of ['stone','glass','water']){
  f.palette[2]=name;
  const result=buildMesh(f,[[],[],faces],TILE);
  assert.equal(result.total,2*f.n*f.n+4*f.n*f.h);
  assert.equal(result.quads,result.total);
 }
});
function software(t){
 const context=surface(240,360);
 const old=[global.document,global.createImageBitmap];
 global.document={createElement:()=>({getContext:()=>surface(2048,2048)})};
 global.createImageBitmap=fixtureBitmap;
 const renderer=new Renderer({clientWidth:240,clientHeight:360,getContext:k=>k==='2d'?context:null},new AbortController().signal);
 t.after(()=>{renderer.dispose();[global.document,global.createImageBitmap]=old;});
 return {renderer,context};
}
test('the actual CPU renderer draws textured dense Bedrock and Java frames on a portrait canvas',async t=>{
 const {renderer,context}=software(t);
 for(const edition of ['bedrock','java']){
  const frame={...scene(16,true,edition),packKey:'busy-'+edition,assets:await assets(true)};
  await renderer.frame(frame);
  const colours=new Set(new Uint32Array(context.data.buffer));
  assert.ok(colours.size>20);assert.equal(renderer.detail.total,359370);
  assert.ok(renderer.detail.reduced&&renderer.detail.quads<=12000);
  assert.equal(renderer.assets.previewCount,0);
  renderer.yawOffset+=1;renderer.draw();
  const simple=scene(16,false,edition);simple.cells.fill(0);simple.cells[12*33*33+14*33+16]=2;
  await renderer.frame({...simple,packKey:frame.packKey});
  assert.equal(renderer.detail.reduced,false);assert.equal(renderer.detail.range,16);
 }
});
test('a corrupt local model falls back to a textured block and refreshes without reopening',async t=>{
 t.mock.timers.enable({apis:['Date'],now:40000});
 const {renderer}=software(t),a=await assets(false);
 a.json['models/block/stone.json'].elements=[null];
 await renderer.frame({...scene(16,false),assets:a,packKey:'p'});
 assert.ok(renderer.assets.broken);assert.ok(renderer.detail.quads>0);assert.equal(renderer.have(),'p');
 t.mock.timers.tick(20001);assert.equal(renderer.have(),'');
 await renderer.frame({...scene(16,false),assets:await assets(false),packKey:'p'});
 assert.equal(renderer.assets.broken,0);assert.equal(renderer.have(),'p');
});
test('failed image decode uses preview and can load clean PNGs on the next repair',async t=>{
 t.mock.timers.enable({apis:['Date'],now:40000});
 const {renderer}=software(t);
 global.createImageBitmap=async()=>{throw Error('bad bitmap');};
 await renderer.frame({...scene(16,false),assets:await assets(false),packKey:'a'});
 assert.equal(renderer.assets.previewCount,1);assert.equal(renderer.assets.broken,1);
 global.createImageBitmap=fixtureBitmap;t.mock.timers.tick(20000);
 await renderer.frame({...scene(16,false),assets:await assets(false),packKey:'a'});
 assert.equal(renderer.assets.previewCount,0);assert.equal(renderer.assets.broken,0);
});
test('server bundle failure returns the terrain and retries its own palette after a cooldown',async t=>{
 t.mock.timers.enable({apis:['Date'],now:100000});
 const source=bundle(),state=scene(16,false),packs=new ViewBundles({loaded:new Map([[state.version,source]])});
 const entry=source.index.get('blockstates/stone.json'),old=entry.local;
 entry.local=900000000;
 const first=await packs.frame(state);assert.ok(first.assetError);assert.equal(first.cells,state.cells);
 entry.local=old;
 assert.ok((await packs.frame(state)).assetError);
 const other={...state,palette:['air','unknown','dirt']};assert.ok((await packs.frame(other)).assets);
 t.mock.timers.tick(20000);
 const retry=await packs.frame(state);assert.ok(retry.assets.png['textures/block/stone.png']);assert.equal(packs.retryPack.size,0);
});

// Execute the shipped app's viewer lifecycle with real renderer logic. The
// simulated GL driver accepts commands or reports an injected fault. The CPU
// fallback draws real pixels. All downloads use generated fixture resources.
function ui(t,mode='cpu'){
 const elements=new Map(),calls=[],jobs=[],responses=[];
 let now=1000;
 const screen=surface(200,300);
 const el=()=>({classList:{add(){},remove(){}},addEventListener(key,fn){this[key]=fn;},showModal(){this.open=true;}});
 function get(id){if(!elements.has(id))elements.set(id,el());return elements.get(id);}
 const driver=new Proxy({createShader:()=>({}),createProgram:()=>({}),createBuffer:()=>({}),createTexture:()=>({}),
  getShaderParameter:()=>mode!=='broken',getProgramParameter:()=>true,isContextLost:()=>false,
  getError:()=>mode==='oom'?1285:0}, {get:(o,k)=>o[k]??(()=>{})});
 function canvas(gpu){
  return Object.assign(el(),{clientWidth:200,clientHeight:300,getContext(type){
   if(type==='webgl')return gpu?driver:null;
   if(type==='2d'&&!gpu)return screen;
   return null;
  },cloneNode(){return canvas(false);},replaceWith(next){elements.set('worldCanvas',next);}});
 }
 elements.set('worldCanvas',canvas(mode!=='cpu'));
 get('viewRange').value='16';
 const ctx=vm.createContext({
  $:get,window:{addEventListener(){}},Date:{now:()=>now},performance,Blob,atob,createImageBitmap:fixtureBitmap,
  document:{createElement:()=>({getContext:()=>surface(2048,2048)})},requestAnimationFrame:setImmediate,
  AbortController,AbortSignal,account:()=>({edition:'bedrock',name:'Test'}),url:()=>'/accounts/test/view',
  async fetch(url,opt){
   const qs=new URL(url,'https://example.invalid').searchParams;
   calls.push({radius:+qs.get('radius'),bundled:qs.get('bundle')==='1',opt,url});
   const value=responses.shift();if(value instanceof Error)throw value;
   if(value===undefined)throw Error('No response scripted');
   return {ok:true,json:async()=>value};
  },
  setTimeout(fn,ms){const item={fn,ms};jobs.push(item);return item;},
  clearTimeout(item){const i=jobs.indexOf(item);if(i>=0)jobs.splice(i,1);}
 });
 const code=file=>fs.readFileSync(path.join(__dirname,'../public',file),'utf8');
 vm.runInContext(code('viewer.js'),ctx);
 vm.runInContext('let viewId='+code('app.js').split('let viewId=')[1].split('// Dedicated dashboard views;')[0],ctx);
 const close=()=>{get('viewDialog').open=false;get('viewDialog').close();};
 t.after(close);
 return {get,calls,jobs,responses,screen,ctx,close,advance(ms){now+=ms;},
  open:()=>ctx.openPlayerView('test'),renderer:()=>vm.runInContext('worldRenderer',ctx),status:()=>get('viewStatus').textContent,
  async settled(){
   for(let n=0;n<500&&!jobs.length;n++)await new Promise(r=>setTimeout(r,5));
   assert.equal(jobs.length,1,'one pending viewer timer expected');
  },async next(){const j=jobs.shift();assert.ok(j);now+=j.ms;await j.fn();}};
}
test('Bedrock dashboard recovers the screenshot case at 16, shows the actual range and clears AutoFix',async t=>{
 const d=ui(t),frame={...scene(),assets:await assets(true),packKey:'busy'};
 d.responses.push(frame);d.open();await d.settled();
 assert.match(d.status(),/Vanilla textures.*AutoFix.*nearby/);assert.doesNotMatch(d.status(),/too complex/i);
 assert.ok(d.renderer().detail.range<16);
 assert.ok(new Set(new Uint32Array(d.screen.data.buffer)).size>20);
 assert.equal(d.get('viewRange').value,'16');
 const light=scene(16,false);light.cells.fill(0);light.cells[12*33*33+14*33+16]=2;
 d.responses.push({...light,packKey:'busy'});await d.next();
 assert.match(d.status(),/Vanilla textures · 16 blocks/);assert.doesNotMatch(d.status(),/AutoFix/);
 assert.equal(d.calls.length,2);d.close();assert.equal(d.jobs.length,0);
});
test('a timed-out large request keeps the old frame and returns to the chosen range after recovery',async t=>{
 const d=ui(t);d.get('viewRange').value='32';
 d.responses.push(scene(16,false),Object.assign(Error('timeout'),{name:'TimeoutError'}),scene(16,false),scene(32,false));
 d.open();await d.settled();const first=d.renderer().last;
 await d.next();assert.match(d.status(),/AutoFix retry.*Last frame/);assert.equal(d.renderer().last,first);
 await d.next();assert.match(d.status(),/smaller request/);
 d.advance(10000);await d.next();assert.match(d.status(),/32 blocks/);
 assert.deepEqual(d.calls.map(c=>c.radius),[16,32,16,32]);assert.equal(d.get('viewRange').value,'32');
 assert.ok(d.calls.every(c=>!c.opt.method&&c.url.includes('/view?')));
});
test('repeated fetch errors use backoff and a temporary plain frame, then recover the texture pack',async t=>{
 const d=ui(t);d.responses.push(Error('temporary'),Error('temporary'),scene(16,false),
  {...scene(16,false),packKey:'clean',assets:await assets(false)});
 d.open();await d.settled();assert.equal(d.jobs[0].ms,500);
 await d.next();assert.equal(d.jobs[0].ms,1000);
 await d.next();assert.match(d.status(),/Terrain preview.*retrying textures/);
 d.advance(15000);await d.next();
 assert.deepEqual(d.calls.map(c=>c.bundled),[true,true,false,true]);assert.match(d.status(),/Vanilla textures/);
});
for(const mode of ['broken','oom','lost'])test('graphics recovery replaces canvas and keeps one polling loop on '+mode,async t=>{
 const d=ui(t,mode),old=d.get('worldCanvas'),a={...scene(16,false),assets:await assets(false),packKey:'stone'};
 d.responses.push(a,a);d.open();await d.settled();
 if(mode==='lost'){
  assert.ok(d.renderer().gl);d.renderer().yawOffset=.7;
  old.webglcontextlost({preventDefault(){}});
  await d.settled();assert.equal(d.renderer().yawOffset,.7);
 }
 assert.ok(d.renderer().software);assert.notEqual(old,d.get('worldCanvas'));
 assert.match(d.status(),/CPU.*AutoFix/);
 assert.ok(new Set(new Uint32Array(d.screen.data.buffer)).size>20);
 assert.equal(d.jobs.length,1);assert.equal(d.calls.length,mode==='broken'?1:2);
 old.webglcontextlost({preventDefault(){}});assert.equal(d.jobs.length,1);
 d.close();assert.equal(d.jobs.length,0);assert.equal(d.renderer(),null);
});
test('closing during a delayed frame cancels all work and a stale response cannot overwrite another view',async t=>{
 const d=ui(t);let release;
 d.responses.push(new Promise(resolve=>{release=resolve;}),scene(16,false,'java'));
 d.open();d.close();assert.ok(d.calls[0].opt.signal.aborted);
 d.open();await d.settled();release(scene(16,true,'bedrock'));await new Promise(setImmediate);
 assert.equal(d.renderer().last.edition,'java');assert.equal(d.jobs.length,1);
});
test('wide view pauses unnecessary large requests while dense and resumes without user input',async t=>{
 const d=ui(t);d.get('viewRange').value='32';
 const heavy={...scene(),assets:await assets(true),packKey:'busy'};
 const light=scene(16,false);light.cells.fill(0);light.cells[100]=2;
 d.responses.push(heavy,{...light,packKey:'busy'},scene(32,false));
 d.open();await d.settled();assert.equal(d.jobs[0].ms,1200);
 await d.next();assert.equal(d.jobs[0].ms,15);await d.next();
 assert.deepEqual(d.calls.map(c=>c.radius),[16,16,32]);
 assert.equal(d.get('viewRange').value,'32');assert.equal(d.renderer().detail.range,32);
});
test('temporary geometry allocation failure retries the same frame at a smaller budget',async t=>{
 const d=ui(t);
 vm.runInContext('Float32Array=class extends Float32Array { constructor(n){if(n>4096*48)throw new RangeError("quota");super(n);} }',d.ctx);
 d.responses.push({...scene(),assets:await assets(true),packKey:'busy'});
 d.open();await d.settled();assert.ok(d.renderer().detail.quads<=4096);
 assert.equal(d.calls.length,1);assert.match(d.status(),/AutoFix/);
});
test('missing pack data refreshes the cache without resetting the graphics context',async t=>{
 const d=ui(t,'good');
 d.responses.push({...scene(16,false),packKey:'missing'},{...scene(16,false),assets:await assets(false),packKey:'missing'});
 d.open();await d.settled();assert.match(d.status(),/Refreshing missing/);
 const original=d.renderer();await d.next();assert.equal(d.renderer(),original);
 assert.match(d.status(),/Vanilla textures/);assert.match(d.calls[1].url,/have=$/);
});
test('the default 16 chunk dashboard loads a small first frame then shows the distant terrain range',async t=>{
 const html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8');
 assert.match(html,/value="256" selected>16 chunks/);
 const d=ui(t);d.get('viewRange').value='256';
 const far={range:256,width:65,step:8,extent:256,sampled:1,heights:Array(65*65).fill(0)};
 far.heights[32]=33*4096+2;
 const a=await assets(false);
 d.responses.push({...scene(16,false),packKey:'one',assets:a},{...scene(32,false),packKey:'one',far});
 d.open();await d.settled();await d.next();
 assert.deepEqual(d.calls.map(c=>c.radius),[16,256]);
 assert.match(d.status(),/16 chunks requested.*256 blocks/);
 assert.equal(d.renderer().detail.extent,256);
});

test('dense Bedrock and Java farms retain real surfaces at 256 blocks even at the lowest memory limit',()=>{
 for(const edition of ['bedrock','java']){
  const f=scene(32,true,edition);
  f.far={step:8,width:65,range:256,heights:Array(4225).fill(34*4096+2)};
  for(const budget of [4096,12000,48000]){
   const mesh=buildMesh(f,[[],[],Array(30).fill(quad)],TILE,new Map(),budget);
   assert.equal(mesh.extent,256);assert.equal(mesh.reduced,true);
   assert.ok(mesh.quads<=budget&&mesh.verts.buffer.byteLength<=budget*192);
   let visible=false;
   for(let i=0;i<mesh.verts.length;i+=8)if(Math.abs(mesh.verts[i]-f.eye[0])>250){visible=true;break;}
   assert.equal(visible,true);
  }
 }
});
test('an empty near preview cannot trap a wide viewer at 16 blocks',async t=>{
 const d=ui(t);d.get('viewRange').value='256';
 const far={range:256,width:65,step:8,extent:256,sampled:1,heights:Array(4225).fill(0)};
 far.heights[32]=33*4096+2;
 d.responses.push({...scene(16,false),known:0},{...scene(32,false),packKey:'one',assets:await assets(false),far,sentView:32,serverView:10});
 d.open();await d.settled();await d.next();
 assert.deepEqual(d.calls.map(v=>v.radius),[16,256]);assert.equal(d.renderer().detail.extent,256);
 assert.match(d.status(),/Client 32 chunks.*Server reports 10 chunks/);
});
test('mobile controls accumulate rapid turns, persist Straight, and clear without moving the player',async t=>{
 const d=ui(t),edits=[];
 d.ctx.api=async (path,method,body)=>{edits.push([method,body.head]);return {applied:true};};
 d.ctx.account=()=>({name:'Bot',currentHead:{yaw:170,pitch:80}});
 d.responses.push(scene(16,false));d.open();await d.settled();
 d.get('headRight').click();d.get('headRight').click();d.get('headLevel').click();
 await new Promise(setImmediate);
 assert.deepEqual(JSON.parse(JSON.stringify(edits.at(-1))),['PATCH',{yaw:-160,pitch:0}]);
 d.get('headUp').click();await new Promise(setImmediate);assert.equal(edits.at(-1)[1].pitch,-10);
 d.get('headClear').click();await new Promise(setImmediate);assert.equal(edits.at(-1)[1],null);
});
