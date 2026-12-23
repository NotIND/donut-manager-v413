'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {EventEmitter}=require('node:events');
const {Manager}=require('../src/manager');
const {Store}=require('../src/store');
const {RecoveryLedger}=require('../src/reliability');
const Health=require('../src/session-health');
const {savedState,transportReason}=require('../src/bedrock-repair');
const ID='22222222-2222-4222-8222-222222222222';
const SECOND='33333333-3333-4333-8333-333333333333';

class Client extends EventEmitter{
 constructor(){
  super();
  this.username='Test';
  this.sent=[];
  this.connection={connected:true,raknet:new EventEmitter()};
  // The native adapter consumes the disconnect before client.close emits.
  this.connection.raknet.on('disconnect',()=>this.close());
  this.serializer={createPacketBuffer:()=>Buffer.from([184,2,4,0])};
 }
 spawn(){
  this.emit('start_game',{runtime_entity_id:7n,dimension:0,player_position:{x:0,y:65.62,z:0}});
  this.emit('spawn');
 }
 queue(name,params){assert.ok(!this._closed);this.sent.push({name,params});}
 packets(name){return this.sent.filter(x=>x.name===name).map(x=>x.params);}
 incoming(name='network_stack_latency'){this.emit('packet',{data:{name}});}
 close(){if(this._closed)return;this._closed=true;this.emit('close');this.removeAllListeners();}
}
function setup(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dm-repair-')),store=new Store(dir);
 const data=store.read();
 data.accounts=[ID,SECOND].map((id,i)=>({id,name:'Bot'+i,email:'test'+i+'@example.invalid',edition:'bedrock',viewDistance:12}));
 data.settings.bedrock={host:'example.invalid',port:19132,version:'1.26.60'};
 store.write(data);
 const clients=[],timers=[],ledger=new RecoveryLedger(dir);
 let clock=500000,lookups=0;
 const deps={
  recoveryLedger:ledger,now:()=>clock,
  blockRegistry:()=>{lookups++;return ()=>({name:'stone'});},
  createBedrock:()=>{const c=new Client();clients.push(c);return c;},
  schedule:(fn,ms)=>{const timer={fn,ms};timers.push(timer);return timer;},
  cancel:o=>o.cancelled=true
 };
 let m=new Manager(store,deps);
 t.after(()=>{m.stopAll();fs.rmSync(dir,{recursive:true,force:true});});
 m.start(ID);
 const f={
  get m(){return m;},get c(){return m.sessions.get(ID).client;},get s(){return m.sessions.get(ID);},
  get lookups(){return lookups;},get stats(){return m.profile(m.account(ID)).stats;},
  clients,timers,store,ledger,advance:ms=>clock+=ms,
  lose(){f.advance(10000);f.c.connection.raknet.emit('disconnect',{reason:'ID_CONNECTION_LOST'});},
  retry(){const timer=f.s.timer;assert.ok(timer&&!timer.cancelled);clock+=timer.ms;timer.fn();return f.c;},
  restart(){m.shutdown();m=new Manager(store,deps);m.restoreRetries();},
  inspect(){f.c.incoming();Health.inspect(m,f.s);}
 };
 return f;
}
const column=(x,z,more={})=>({x,z,dimension:0,sub_chunk_count:0,payload:Buffer.from([1,0,255,0]),...more});
const radius=c=>c.packets('request_chunk_radius').map(p=>p.chunk_radius);
const request='subchunk_request',ack='serverbound_loading_screen';

test('25 empty columns, movement and explicit request-mode columns cause no AFK requests or palette work',t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
 const f=setup(t),c=f.c;
 c.spawn();
 for(let x=-2;x<=2;x++)for(let z=-2;z<=2;z++)c.emit('level_chunk',column(x,z));
 c.emit('move_player',{runtime_id:7n,position:{x:1,y:66,z:1}});
 t.mock.timers.tick(10000);
 assert.equal(f.lookups,0);
 assert.deepEqual(c.sent.map(p=>p.name),['request_chunk_radius']);
 f.s.worldView.snapshot(0,16);t.mock.timers.tick(2000);
 assert.equal(c.packets(request).length,0);
 assert.equal(f.lookups,1);
 for(let x=-2;x<=2;x++)for(let z=-2;z<=2;z++)c.emit('level_chunk',column(x,z,{highest_subchunk_count:18}));
 t.mock.timers.tick(10000);
 assert.equal(c.packets(request).length,0);
 f.s.worldView.snapshot(0,32);t.mock.timers.tick(1);
 const batch=c.packets(request);
 assert.equal(batch.length,1);assert.equal(batch[0].requests.length,12);
 f.s.worldView.snapshot(0,32);t.mock.timers.tick(100);
 assert.equal(c.packets(request).length,1);
 f.m.stop(ID);t.mock.timers.tick(5000);assert.equal(c.packets(request).length,1);
});
test('two radius senders collapse to a single normalized request in either join order',t=>{
 const f=setup(t),first=f.c;
 first.queue('request_chunk_radius',{chunk_radius:10});first.spawn();
 assert.deepEqual(first.packets('request_chunk_radius'),[{chunk_radius:12,max_radius:12}]);
 f.m.stop(ID);f.m.start(ID);const second=f.c;
 second.spawn();f.advance(500);second.queue('request_chunk_radius',{chunk_radius:10});
 f.m.update(ID,{viewDistance:20});
 second.queue('request_chunk_radius',{chunk_radius:12});
 assert.deepEqual(radius(second),[12,20]);
 first.queue('request_chunk_radius',{});assert.deepEqual(radius(first),[12]);
});
test('ten-second silent failures preserve one retry chain, online time and Stop through the 30s ceiling',t=>{
 const f=setup(t);
 for(const [i,wait] of [5,10,15,20,25,30,30,30].entries()){
  const c=f.c;c.spawn();c.emit('spawn');
  c.incoming('level_chunk');c.emit('level_chunk',column(0,0));
  assert.equal(c.packets(ack).length,i===1?1:0);
  assert.deepEqual(radius(c),[i>=2?8:12]);
  assert.ok(c.sent.every(p=>[ack,'request_chunk_radius'].includes(p.name)));
  f.lose();
  assert.equal(f.stats.runOnlineMs,10000*(i+1));
  assert.match(f.stats.lastDisconnect,/10\.0s online, RakNet connection lost, last packet level_chunk/);
  assert.match(f.stats.lastDisconnect,/chunks 1, viewer requests 0/);
  assert.equal(c.connection.raknet.listenerCount('disconnect'),1);
  c.emit('error',Error('late event'));c.emit('close');
  assert.equal(f.timers.length,i+1);assert.equal(f.s.timer.ms,wait*1000);
  const timer=f.s.timer;
  if(i<7)f.retry();else f.m.stop(ID);
  timer.fn();assert.equal(f.clients.length,Math.min(i+2,8));
 }
 assert.equal(f.m.sessions.size,0);assert.deepEqual(f.ledger.pending(),{});
 f.m.start(ID);f.c.spawn();assert.deepEqual(radius(f.c),[12]);assert.equal(f.stats.bedrockAutoFix,'');
});
function reduced(f){
 for(let i=0;i<2;i++){f.c.spawn();f.lose();f.retry();}
 f.c.spawn();assert.deepEqual(radius(f.c),[8]);
}
test('temporary lower distance stays local, waits for incoming traffic and backs off after a relapse',t=>{
 const f=setup(t);reduced(f);
 f.m.start(SECOND);const other=f.m.sessions.get(SECOND).client;other.spawn();
 assert.deepEqual(radius(other),[12]);assert.equal(f.m.account(ID).viewDistance,12);
 assert.match(f.stats.bedrockAutoFix,/temporary 8-chunk/);
 f.advance(85000);f.inspect();f.advance(22000);Health.inspect(f.m,f.s);
 assert.deepEqual(radius(f.c),[8]);
 f.inspect();assert.deepEqual(radius(f.c),[8,12]);assert.equal(f.stats.bedrockAutoFix,'');
 f.lose();assert.equal(f.s.repairState.longWait,true);
 f.retry().spawn();f.advance(90000);f.inspect();assert.deepEqual(radius(f.c),[8]);
 f.advance(210000);f.inspect();assert.deepEqual(radius(f.c),[8,12]);
 f.advance(31000);f.lose();assert.equal(f.s.timer.ms,5000);
 assert.deepEqual(radius(other),[12]);
});
test('a user distance change wins immediately, and a small saved radius is never increased',t=>{
 const f=setup(t);reduced(f);
 f.m.update(ID,{viewDistance:16});f.advance(90000);f.inspect();assert.deepEqual(radius(f.c),[8,16]);
 f.m.update(ID,{viewDistance:4});
 for(let i=0;i<3;i++){f.lose();f.retry().spawn();assert.deepEqual(radius(f.c),[4]);}
});
test('a close just after terrain polling switches to passive viewer across restart until Stop',t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
 const f=setup(t);f.c.spawn();
 const add=()=>f.c.emit('level_chunk',column(0,0,{highest_subchunk_count:18}));
 add();f.s.worldView.snapshot(0,16);t.mock.timers.tick(1);
 assert.equal(f.c.packets(request).length,1);
 f.lose();f.advance(2000);f.restart();
 assert.equal(f.s.timer.ms,3000);assert.equal(f.s.repairState.passive,true);
 f.retry().spawn();add();f.c.emit('level_chunk',column(1,0));
 const frame=f.s.worldView.snapshot(0,16);t.mock.timers.tick(5000);
 assert.ok(frame.passiveView&&frame.known>0);assert.equal(f.c.packets(request).length,0);
 assert.match(f.stats.bedrockAutoFix,/passive viewer/);
 f.m.stop(ID);f.m.start(ID);assert.equal(f.s.repairState.passive,false);
});
test('optional packet failures leave the online session usable and do not retry a broken codec',t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
 const f=setup(t);f.c.spawn();f.lose();f.retry();
 f.c.serializer.createPacketBuffer=()=>{throw Error('test');};f.c.spawn();
 f.c.emit('level_chunk',column(0,0,{sub_chunk_count:-2}));f.s.worldView.snapshot(0,16);
 t.mock.timers.tick(50);
 assert.equal(f.s.status,'ONLINE');assert.equal(f.s.repairState.passive,true);
 assert.equal(f.s.repairState.ackFailed,true);assert.deepEqual(f.c.sent.map(p=>p.name),['request_chunk_radius']);
 f.lose();f.retry().spawn();assert.deepEqual(f.c.packets(ack),[]);
});
test('explicit kicks, maintenance, auth failures and pre-spawn network losses stay distinct from silent drops',t=>{
 const f=setup(t);
 f.c.close();assert.match(f.stats.lastDisconnect,/before spawn/);
 f.retry().emit('play_status',{status:'failed_client'});assert.equal(f.s.repairState.quick,0);
 f.retry().spawn();f.c.emit('disconnect',{message:'Server maintenance',reason:4});f.c.close();
 assert.match(f.stats.lastDisconnect,/Server maintenance/);assert.equal(f.s.repairState.quick,0);
 f.retry().spawn();f.c.emit('kick',{message:'Server restarting'});assert.match(f.stats.lastDisconnect,/Server restarting/);
 f.retry().spawn();f.m.stat(ID).maintenancePending=true;f.lose();
 assert.equal(f.s.repairState.quick,0);assert.equal(f.s.repairState.passive,false);
});
test('health observer catches broken sessions that never emitted close, without two timers',t=>{
 const f=setup(t);const c=f.c;c.spawn();f.advance(10000);c.connection.connected=false;
 Health.inspect(f.m,f.s);c.emit('close');Health.inspect(f.m,f.s);
 assert.equal(f.timers.length,1);assert.equal(f.s.repairState.quick,1);
 const next=f.retry();next.emit('spawn');assert.deepEqual(next.packets(ack),[]);
 next.emit('start_game',{runtime_entity_id:7n});assert.deepEqual(next.packets(ack),[{type:2}]);
});
test('transport observations and persisted settings reject untrusted fields',t=>{
 const f=setup(t);f.c.spawn();
 f.c.incoming('bad packet with secret');f.c.connection.raknet.emit('disconnect',{reason:'token=secret; ip=192.0.2.2'});
 assert.doesNotMatch(f.stats.lastDisconnect,/secret|192\.0/);
 assert.equal(transportReason({reason:22}),'code 22');
 assert.deepEqual(savedState({quick:500,passive:'yes',secret:true}),{quick:0,passive:false,longWait:false,ackFailed:false});
});
test('an explicit terrain violation disables optional requests, with one reconnect',t=>{
 const f=setup(t);f.c.spawn();f.s.repair.viewerRequest(3);
 f.c.emit('packet_violation_warning',{packet_id:175});
 assert.equal(f.s.repairState.passive,true);assert.equal(f.timers.length,1);
 assert.match(f.stats.lastDisconnect,/violation.*175/);
});
test('an incompatible loading acknowledgement is suppressed even when encoding returned bytes',t=>{
 const f=setup(t);f.c.spawn();f.lose();
 const c=f.retry();
 c.deserializer={parsePacketBuffer:()=>({data:{name:'unknown'}})};
 c.spawn();assert.equal(f.s.status,'ONLINE');assert.equal(f.s.repairState.ackFailed,true);
 assert.deepEqual(c.packets(ack),[]);
});
test('a protocol warning disables only the rejected recovery packet on the next connection',t=>{
 const f=setup(t);f.c.spawn();f.lose();
 const c=f.retry();
 c.deserializer={parsePacketBuffer:()=>({data:{name:ack,params:{type:2}}})};
 c.spawn();assert.deepEqual(c.packets(ack),[{type:2}]);
 c.emit('packet_violation_warning',{packet_id:312});
 f.retry().spawn();assert.deepEqual(f.c.packets(ack),[]);
 assert.equal(f.s.repairState.passive,false);
});
test('re-advertising a column preserves previously supplied sections without a duplicate burst',t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
 const f=setup(t),c=f.c;c.spawn();
 const add=()=>c.emit('level_chunk',column(0,0,{highest_subchunk_count:18}));
 add();const w=f.s.worldView;w.snapshot(0,16);t.mock.timers.tick(1);
 const {origin,requests}=c.packets(request)[0];
 c.emit('subchunk',{origin,dimension:0,entries:requests.map(o=>({dx:o.x,dy:o.y,dz:o.z,result:6}))});
 const known=w.snapshot(0,16).known;assert.ok(known>0);
 add();assert.equal(w.snapshot(0,16).known,known);
 t.mock.timers.tick(1000);assert.equal(c.packets(request).length,1);
});

test('chat still arriving during ignored /home and /settings repairs only the affected account',t=>{
 const f=setup(t);f.c.spawn();f.m.start(SECOND);const other=f.m.sessions.get(SECOND).client;other.spawn();
 const first=f.c;
 first.emit('text',{type:'system',message:'§r§fFinding random location'});
 f.advance(23000);f.m.send(ID,'/home 3');f.advance(43000);
 first.incoming('text');first.emit('text',{type:'system',message:'Another player was shot by a skull from Wither'});
 f.m.send(ID,'/home');f.advance(8000);f.m.send(ID,'/settings');f.advance(21000);
 first.emit('text',{source_name:'Other',message:'You have been teleported to your home.'});
 f.inspect();
 assert.equal(f.s.status,'RECONNECT_WAIT');assert.equal(f.s.timer.ms,5000);
 assert.match(f.stats.lastDisconnect,/unanswered commands/);assert.equal(f.timers.length,1);
 assert.equal(f.m.sessions.get(SECOND).client,other);assert.equal(other._closed,undefined);
 const retry=f.retry();retry.spawn();
 assert.deepEqual(retry.packets('command_request'),[]);assert.deepEqual(other.packets('command_request'),[]);
 f.m.send(ID,'/settings');f.advance(8000);f.m.send(ID,'/home');f.advance(25000);f.inspect();
 assert.equal(f.s.status,'ONLINE');assert.match(f.stats.commandStatus,/unconfirmed/);
});
test('only matching command output, menu replies and direct feedback settle a command watch',t=>{
 const f=setup(t),c=f.c;c.spawn();f.m.send(ID,'/settings');f.advance(5000);f.m.send(ID,'/home');
 const [first,second]=c.packets('command_request');
 assert.equal(first.origin.uuid,second.origin.uuid);assert.notEqual(first.origin.request_id,second.origin.request_id);
 c.emit('command_output',{origin:{request_id:'different'},output:[]});assert.equal(f.s.commands.pending.length,2);
 c.emit('command_output',{origin:first.origin,output:[]});assert.equal(f.s.commands.pending.length,1);
 c.emit('modal_form_request',{form_id:10,data:'{"type":"form","title":"Homes","buttons":[]}'});
 assert.equal(f.s.commands.pending.length,0);assert.match(f.stats.commandStatus,/Menu received/);
 f.advance(30000);f.inspect();assert.equal(f.s.status,'ONLINE');
});
test('Bedrock acknowledges a server dimension change once per transition using this bot runtime ID',t=>{
 const f=setup(t),c=f.c;c.spawn();
 for(const id of [22,22,23])c.emit('change_dimension',{dimension:1,position:{x:1,y:60,z:3},loading_screen_id:id});
 assert.deepEqual(c.packets('player_action').map(p=>[p.action,p.runtime_entity_id]),[['dimension_change_ack',7n],['dimension_change_ack',7n]]);
 c.serializer.createPacketBuffer=()=>{throw Error('unsupported');};
 c.emit('change_dimension',{dimension:0,loading_screen_id:24});
 assert.equal(c.packets('player_action').length,2);assert.equal(f.s.status,'ONLINE');
});
test('silent /home 3 tries the ordered queue once, then one fresh connection resumes the saved recovery',t=>{
 const f=setup(t);f.m.update(ID,{homeCommand:'/home 3'});const c=f.c,direct=[];c.write=(n,p)=>direct.push([n,p]);c.spawn();
 const home=f.s.homeTimer;f.advance(home.ms);home.fn();
 assert.equal(direct.length,1);assert.equal(c.packets('command_request').length,0);
 f.advance(30000);f.inspect();assert.equal(c.packets('command_request').length,1);
 assert.equal(c.packets('command_request')[0].command,'/home 3');
 f.advance(21000);f.inspect();assert.equal(f.s.status,'RECONNECT_WAIT');
 const next=f.retry();next.spawn();const queued=f.s.homeTimer;f.advance(queued.ms);queued.fn();
 next.emit('move_player',{runtime_id:7n,mode:'teleport',position:{x:100,y:68,z:30}});
 assert.equal(f.stats.homePhase,'done');assert.equal(next.packets('command_request').length,1);
 assert.equal(next.packets('text').length,0);f.advance(65000);f.inspect();assert.equal(f.s.status,'ONLINE');
});
test('manual payment and general chat never generate retries, extra commands or a forced reconnect',t=>{
 const f=setup(t);f.c.spawn();f.m.send(ID,'/pay User 1');f.advance(6000);f.m.send(ID,'/pay User 2');
 f.m.send(ID,'hello');f.advance(60000);f.inspect();assert.equal(f.s.status,'ONLINE');
 assert.equal(f.c.packets('command_request').length,2);assert.equal(f.c.packets('text').length,1);
});
test('Bedrock viewer asks for 16 chunks once, restores 12 and respects an active AutoFix limit',t=>{
 const f=setup(t);f.c.spawn();f.c.emit('level_chunk',column(0,0));
 f.m.playerView(ID,256);f.m.playerView(ID,256);assert.deepEqual(radius(f.c),[12,16]);
 assert.equal(f.m.account(ID).viewDistance,12);f.advance(15000);f.inspect();
 assert.deepEqual(radius(f.c),[12,16,12]);
 f.m.stop(ID);f.m.start(ID);reduced(f);f.c.emit('level_chunk',column(0,0));
 f.m.playerView(ID,256);assert.deepEqual(radius(f.c),[8]);
});
test('a saved menu command stops verification when a server menu arrives, even if closed before the next check',t=>{
 const f=setup(t);f.m.update(ID,{homeCommand:'/home'});f.c.spawn();
 const timer=f.s.homeTimer;f.advance(timer.ms);timer.fn();
 f.c.emit('modal_form_request',{form_id:10,data:'{"type":"form","title":"Homes","buttons":[]}'});
 assert.equal(f.stats.homePhase,'menu');f.s.gameForm=null;
 f.advance(40000);f.inspect();assert.equal(f.c.packets('command_request').length,1);
});
test('a manual command at the retry deadline takes precedence over the old scheduled route',t=>{
 const f=setup(t);f.m.update(ID,{homeCommand:'/home 3'});f.c.spawn();
 const timer=f.s.homeTimer;f.advance(timer.ms);timer.fn();f.advance(30000);
 f.m.send(ID,'/home farm');f.advance(20000);f.inspect();
 assert.equal(f.s.status,'ONLINE');assert.deepEqual(f.c.packets('command_request').map(p=>p.command),['/home 3','/home farm']);
});

test('10,000 death notices do not evict a command, trigger maintenance, or hide replies',t=>{
 const f=setup(t),c=f.c;c.spawn();
 f.m.send(ID,'/settings');
 const lines=['§r.Piper36455 withered away','§rSomebody was shot by a skull from Wither',
  '§rJay fell from a high place','EdgyKibbles3403 withered away whilst fighting Wither',
  '.dreadpirate8886 tried to swim in lava','Maintenance drowned','§r.Jacefnx drowned'];
 for(let i=0;i<10000;i++){
  c.incoming('text');c.emit('text',{type:'system',message:lines[i%lines.length]});
 }
 assert.equal(f.s.home.noticeUntil,-1);
 assert.equal(f.stats.hiddenDeaths,10000);assert.equal(f.m.chats.get(ID).length,1);
 c.emit('text',{type:'system',message:'§r.Test drowned'});
 c.emit('text',{type:'chat',source_name:'Other',message:'Someone drowned'});
 c.emit('text',{type:'system',message:'§r§fYou earned a shard for playing'});
 assert.deepEqual(f.m.chats.get(ID).map(m=>m.message),['/settings','.Test drowned','Other: Someone drowned','You earned a shard for playing']);
 c.emit('modal_form_request',{form_id:2,data:'{"type":"form","title":"Settings","buttons":[]}'});
 assert.equal(f.m.liveMenu(ID).gameMenu.title,'Settings');f.advance(30000);f.inspect();
 assert.equal(c.packets('command_request').length,1);
});
test('a single unanswered settings opener gets one retry and then only that profile reconnects',t=>{
 const f=setup(t),c=f.c;c.spawn();f.m.start(SECOND);const peer=f.m.sessions.get(SECOND).client;peer.spawn();
 f.m.send(ID,'/settings');f.advance(19000);f.inspect();assert.equal(c.packets('command_request').length,1);
 f.advance(1000);f.inspect();f.inspect();
 const [a,b]=c.packets('command_request');assert.equal(b.command,'/settings');assert.notEqual(a.origin.request_id,b.origin.request_id);
 f.advance(21000);f.inspect();assert.equal(f.s.status,'RECONNECT_WAIT');assert.equal(f.timers.length,1);
 assert.equal(f.m.sessions.get(SECOND).client,peer);
 const newBot=f.retry();newBot.spawn();f.advance(30000);f.inspect();assert.equal(newBot.packets('command_request').length,0);
});
test('late original settings response suppresses further action and preserves a real form',t=>{
 const f=setup(t),c=f.c;c.spawn();f.m.send(ID,'/settings');f.advance(21000);f.inspect();
 c.emit('command_output',{origin:c.packets('command_request')[0].origin,output:[]});
 c.emit('packet',{data:{name:'modal_form_request',params:{form_id:12,data:'{"title":"Settings","type":"form","buttons":[]}'}}});
 f.advance(30000);f.inspect();assert.equal(f.s.status,'ONLINE');assert.equal(f.s.gameForm.title,'Settings');
 assert.equal(c.packets('command_request').length,2);
});
test('declines, maintenance, new user actions and Stop cancel the pending menu retry',t=>{
 for(const cause of ['You do not have permission','Please wait 40s','Server in maintenance','Stop','chat','/pay test 1']){
  const f=setup(t),c=f.c;c.spawn();f.m.send(ID,'/settings');
  if(cause==='Stop')f.m.stop(ID);
  else if(cause==='chat'||cause.startsWith('/'))f.m.send(ID,cause);
  else c.emit('text',{type:'system',message:cause});
  if(f.s){f.advance(25000);f.inspect();assert.equal(f.s.status,'ONLINE');}
  assert.equal(c.packets('command_request').filter(p=>p.command==='/settings').length,1);
 }
});
function transport(c){
 const batches=[];
 c.sendQ=[];c.sendIds=[];
 c.connection.sendReliable=(frame,immediate)=>{batches.push({frame,immediate});};
 c.sendMCPE=frame=>{try{c.connection.sendReliable(frame);}catch{/* pinned client swallows errors */}};
 c.write=(name,params)=>c.sendMCPE([{name,params}]);
 const queued=c.queue;
 c.queue=(name,params)=>{
  if(name==='request_chunk_radius')return queued(name,params);
  c.sendQ.push({name,params});c.sendIds.push(name);
 };
 c.onTick=()=>{const batch=c.sendQ;c.sendQ=[];c.sendIds=[];c.sendMCPE(batch);};
 return batches;
}
test('interactive batch preserves order, flushes immediately and restores normal background priority',t=>{
 const f=setup(t),c=f.c;c.spawn();const batches=transport(c),original=c.connection.sendReliable;
 c.queue('modal_form_response',{});c.queue('player_auth_input',{});
 assert.equal(f.m.send(ID,'/settings').transportObserved,true);
 assert.deepEqual(batches[0].frame.map(p=>p.name),['modal_form_response','player_auth_input','command_request']);
 assert.equal(batches[0].immediate,true);assert.equal(c.sendQ.length,0);
 assert.equal(f.m.send(ID,'hello').transportObserved,true);assert.equal(batches[1].frame[0].name,'text');
 assert.equal(c.connection.sendReliable,original);
 c.queue('network_stack_latency',{});c.onTick();assert.equal(batches[2].immediate,undefined);
});
test('a swallowed local send failure never appears as success or replays chat or payments',t=>{
 for(const input of ['/pay Someone 2','hello','/settings']){
  const f=setup(t),c=f.c;c.spawn();transport(c);
  c.connection.sendReliable=()=>{throw Error('hidden send failure');};
  assert.throws(()=>f.m.send(ID,input),/Delivery unknown/);
  assert.equal(f.s.status,'RECONNECT_WAIT');assert.equal(f.m.chats.has(ID),false);
  const next=f.retry();next.spawn();assert.equal(next.packets('command_request').length,0);
  assert.equal(next.packets('text').length,0);
 }
});
test('Bedrock 32 chunk request is independent of a 16 chunk viewer and an 8 chunk server report',t=>{
 const f=setup(t),c=f.c;c.spawn();
 f.m.update(ID,{viewDistance:32});c.emit('chunk_radius_update',{chunk_radius:8});
 c.emit('level_chunk',column(0,0));const frame=f.m.playerView(ID,256);
 assert.deepEqual(c.packets('request_chunk_radius').at(-1),{chunk_radius:32,max_radius:32});
 assert.equal(frame.sentView,32);assert.equal(frame.serverView,8);assert.equal(frame.far.range,256);
 f.advance(18000);f.inspect();assert.equal(f.s.wireView,32);
 f.m.stop(ID);f.m.start(ID);f.c.spawn();assert.deepEqual(radius(f.c),[32]);
});
test('Bedrock turn-only mode sends exact yaw, level pitch and zero movement and restores after teleport and reconnect',t=>{
 const f=setup(t),c=f.c;c.spawn();const head={yaw:45,pitch:0};
 assert.equal(c.packets('player_auth_input').length,0);
 assert.equal(f.m.update(ID,{head}).applied,true);
 const first=c.packets('player_auth_input')[0];
 assert.deepEqual([first.yaw,first.head_yaw,first.pitch],[45,45,0]);assert.deepEqual(first.move_vector,{x:0,z:0});
 c.emit('move_player',{runtime_id:7n,mode:'teleport',yaw:0,pitch:70,position:{x:100,y:60,z:0}});
 assert.equal(c.packets('player_auth_input').at(-1).position.x,100);assert.equal(f.s.worldView.pitch,0);
 assert.equal(f.s.worldView.yaw,45);f.lose();const next=f.retry();next.spawn();
 assert.equal(next.packets('player_auth_input')[0].yaw,45);
 assert.equal(f.m.account(SECOND).head,undefined);
 f.m.update(ID,{head:null});f.m.stop(ID);f.m.start(ID);f.c.spawn();
 assert.equal(f.c.packets('player_auth_input').length,0);
});

test('a stale maintenance announcement cannot silence Bedrock command repair five hours later',t=>{
 const f=setup(t);f.c.spawn();
 f.c.emit('text',{type:'system',message:'Server under maintenance'});
 f.advance(5*3600000);f.inspect();const first=f.c;
 f.m.send(ID,'/settings');f.advance(21000);f.inspect();
 assert.equal(first.packets('command_request').length,2);
 first.emit('text',{type:'system',message:'Other player earned a shard'});
 f.advance(21000);f.inspect();
 assert.equal(f.s.status,'RECONNECT_WAIT');assert.equal(f.s.timer.ms,5000);
 const c=f.retry();c.spawn();assert.equal(c.packets('command_request').length,0);
 f.m.send(ID,'/settings');c.emit('modal_form_request',{form_id:4,data:'{"type":"form","title":"Settings","buttons":[]}'});
 assert.equal(f.m.liveMenu(ID).gameMenu.title,'Settings');
});
test('a frozen outbound Bedrock queue triggers recovery even when inbound chat continues',t=>{
 const f=setup(t),c=f.c;c.spawn();c.sendQ=[Buffer.from([19])];f.inspect();
 f.advance(5000);c.incoming('text');f.inspect();assert.equal(f.s.status,'RECONNECT_WAIT');
 assert.match(f.stats.lastDisconnect,/queue stopped draining/);
});
test('manual menu commands are observed without replay and repair a silent profile',t=>{
 const f=setup(t),c=f.c;c.spawn();f.m.send(ID,'/shop');f.advance(8000);f.m.send(ID,'/ah');
 f.advance(21000);f.inspect();assert.equal(f.s.status,'RECONNECT_WAIT');
 assert.deepEqual(c.packets('command_request').map(p=>p.command),['/shop','/ah']);
});
test('Bedrock AFK keeps 32 without an open viewer and counts loaded remote columns',t=>{
 const f=setup(t),c=f.c;f.m.update(ID,{viewDistance:32});c.spawn();
 for(const x of [-32,-31,0,1,32])c.emit('level_chunk',column(x,0,{sub_chunk_count:1,payload:Buffer.from([9,1,4,1,2])}));
 f.advance(20000);f.inspect();assert.deepEqual(radius(c),[32]);
 assert.equal(f.lookups,0);assert.deepEqual(f.stats.afkArea,{columns:5,ready:5,extent:32});
 c.viewDistance=8;f.advance(20000);f.inspect();assert.equal(c.viewDistance,32);assert.deepEqual(radius(c),[32,32]);
 c.emit('chunk_radius_update',{chunk_radius:16});
 f.advance(180000);f.inspect();assert.deepEqual(radius(c),[32,32]);
 assert.equal(f.m.profile(f.m.account(ID)).serverViewDistance,16);
 const frame=f.m.playerView(ID,512);assert.equal(frame.far.range,512);assert.equal(frame.far.extent,512);
 f.m.update(ID,{viewDistance:8});f.advance(20000);f.inspect();
 assert.equal(f.s.worldView.outer.size,0);assert.equal(f.s.worldView.outerBytes,0);
 assert.equal(radius(c).at(-1),8);
});
test('AFK at 32 requests only advertised sections within the server cap and respects passive mode',t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:500000});
 const f=setup(t),c=f.c;f.m.update(ID,{viewDistance:32});c.spawn();
 for(const x of [1,16,32])c.emit('level_chunk',column(x,0,{highest_subchunk_count:20}));
 c.emit('chunk_radius_update',{chunk_radius:16});
 f.advance(15000);f.inspect();t.mock.timers.tick(1);
 const batch=c.packets(request);assert.equal(batch.length,1);
 assert.ok(batch[0].requests.every(p=>p.x<=16));assert.ok(batch[0].requests.some(p=>p.x===16));
 c.emit('chunk_radius_update',{chunk_radius:32});
 f.advance(5000);t.mock.timers.tick(5000);f.inspect();t.mock.timers.tick(1);
 assert.ok(c.packets(request).at(-1).requests.some(p=>p.x===32));
 f.s.repair.pauseViewer('testing');const count=c.packets(request).length;
 f.advance(12000);t.mock.timers.tick(12000);f.inspect();t.mock.timers.tick(12000);
 assert.equal(c.packets(request).length,count);assert.equal(f.lookups,0);
});
