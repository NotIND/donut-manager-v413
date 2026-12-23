'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {EventEmitter}=require('node:events');
const {Manager}=require('../src/manager');
const {Store}=require('../src/store');
const {RecoveryLedger}=require('../src/reliability');
const Health=require('../src/session-health');
const {classify,eligible}=require('../src/maintenance');
const id='11111111-1111-4111-8111-111111111111';
const blocked='§cThis server is currently under maintenance! Please try again later.';
const open='§aMaintenance has ended!';
const pos={x:10,y:64,z:1};

function fixture(t,edition='java',homeCommand='/home farm'){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'dm-maintenance-'));
 const store=new Store(root),ledger=new RecoveryLedger(root),data=store.read();
 data.accounts=[{id,edition,name:'Private',email:'test@example.invalid',homeCommand,sneak:true,bedrockInput:edition==='bedrock'}];
 store.write(data);
 const timers=[],clients=[],sent=[],managers=[];
 let now=100000;
 const schedule=(fn,ms)=>{const task={fn,ms,due:now+ms,active:true};timers.push(task);return task;};
 function create(){
  const c=new EventEmitter();clients.push(c);c.username='Example';c._client=new EventEmitter();
  c._client.write=()=>{};c.setControlState=(name,value)=>{c[name]=value;};
  c.setSettings=()=>{};c.entity={position:{...pos}};c.entityId=42n;
  c.quit=()=>c.emit('end','end');c.close=()=>{c._closed=true;c.emit('close');};
  c.chat=message=>{sent.push(message);c._client.write('chat_command',{});};
  c.queue=(name,p)=>{if(name==='command_request')sent.push(p.command);};
  c.serializer={createPacketBuffer:()=>Buffer.from([1])};
  return c;
 }
 const make=()=>{
  const m=new Manager(store,{recoveryLedger:ledger,createBot:create,createBedrock:create,
    schedule,cancel:task=>{task.active=false;},now:()=>now});
  managers.push(m);return m;
 };
 let m=make();m.start(id);
 const client=()=>clients.at(-1);
 const session=()=>m.sessions.get(id);
 const profile=()=>m.snapshot().accounts[0];
 const pending=()=>timers.filter(t=>t.active);
 const advance=ms=>{now+=ms;if(session()?.status==='ONLINE')session().lastPacketAt=now;};
 function next(expected){
  assert.equal(pending().length,1,'exactly one recovery or login timer');
  const timer=pending()[0];if(expected!=null)assert.equal(timer.ms,expected);
  timer.active=false;advance(Math.max(0,timer.due-now));timer.fn();return timer;
 }
 function spawn(){
  const c=client();
  if(edition==='bedrock')c.emit('start_game',{runtime_entity_id:42n,player_position:{...pos}});
  c.emit('spawn');return c;
 }
 function message(text){
  if(edition==='java')client().emit('messagestr',text,'system');
  else client().emit('text',{type:'system',message:text});
 }
 function move(x){
  const c=client(),point={...pos,x};
  if(edition==='bedrock')c.emit('move_player',{runtime_id:42n,mode:'teleport',position:point});
  else{c.entity.position=point;c.emit('forcedMove');}
 }
 function kick(text='Network timeout'){
  if(edition==='java')client().emit('kicked',text);
  else client().emit('kick',{message:text});
 }
 function restart(){m.shutdown();m=make();m.restoreRetries();}
 t.after(()=>{for(const manager of managers)manager.shutdown();fs.rmSync(root,{recursive:true,force:true});});
 return {ledger,store,clients,client,session,profile,next,pending,spawn,message,move,kick,restart,sent,advance,get m(){return m;}};
}

test('maintenance matcher accepts formatted and structured notices, ignores spoofed messages and warmups',()=>{
 for(const msg of [blocked,'SERVER IS IN MAINTENANCE','ᴍᴀɪɴᴛᴇɴᴀɴᴄᴇ','The target server is restarting',
  {text:'Server ',extra:[{text:'under maintenance'}]},'server_under_maintenance'])assert.equal(classify(msg),'blocked',JSON.stringify(msg));
 for(const msg of [open,'The server is back online','Server is no longer in maintenance','Maintenance complete.'])assert.equal(classify(msg),'open',msg);
 assert.equal(classify('Maintenance starts in 10 minutes'),'notice');
 for(const msg of ['<Steve> Server in maintenance','Alex: Maintenance ended','Teleporting in 5 seconds…','/home farm'])assert.equal(classify(msg),'');
 for(const command of ['/home','/HOME 2','/warp farm','/homes base_3'])assert.ok(eligible(command));
 for(const command of ['/pay player 100','/login password','/home delete','/homes remove','/home 1 /pay','/msg maintenance'])assert.ok(!eligible(command));
});
for(const edition of ['java','bedrock']){
 test(edition+' stays at the farm when maintenance does not disconnect it',t=>{
  const f=fixture(t,edition);f.spawn();f.next();f.move(200);
  f.advance(3600000);f.message(blocked);f.message(open);
  assert.equal(f.profile().status,'ONLINE');assert.equal(f.pending().length,0);
  assert.deepEqual(f.sent,['/home farm']);assert.equal(f.clients.length,1);
 });
 test(edition+' handles login, rejection for over an hour and home teleport on the same connection',t=>{
  const f=fixture(t,edition);f.spawn();f.next();f.move(200);
  f.kick('Down for maintenance');f.next(5000);f.spawn();f.next();
  for(let i=0;i<125;i++){
   f.message(blocked);f.message(blocked);
   assert.equal(f.profile().stats.maintenancePending,true);
   assert.equal(f.profile().status,'ONLINE');
   f.next(30000);
  }
  assert.equal(f.profile().stats.homeRetries,125);
  f.message('Teleporting in 5 seconds');f.move(11);
  assert.equal(f.pending().length,1);
  f.move(500);assert.equal(f.pending().length,1,'wrong destination');
  f.move(200);assert.equal(f.pending().length,0);
  assert.equal(f.profile().stats.homePhase,'done');
  assert.equal(f.profile().stats.maintenancePending,false);
  assert.equal(f.clients.length,2);assert.equal(f.sent.length,127);
  assert.ok(f.sent.every(x=>x==='/home farm'));
 });
 test(edition+' advances one retry on an end notice, accepts server success and ignores a stale timer',t=>{
  const f=fixture(t,edition);f.spawn();f.next();f.message(blocked);
  const stale=f.pending()[0];f.message(open);f.message(open);stale.fn();assert.equal(f.sent.length,1);
  f.next(5000);f.message('You have been teleported to your home!');
  assert.equal(f.pending().length,0);assert.equal(f.sent.length,2);
  assert.equal(f.profile().stats.homePhase,'done');
 });
 test(edition+' counts one hour, pauses offline, resumes and only resets the run on manual Start',t=>{
  const f=fixture(t,edition,'');f.spawn();f.advance(3600000);
  assert.equal(f.profile().stats.runOnlineMs,3600000);
  f.kick();assert.equal(f.profile().stats.runOnlineMs,3600000);
  f.next(5000);f.advance(18000);f.spawn();assert.equal(f.profile().stats.runOnlineMs,3600000);
  f.advance(7000);f.client().emit('spawn');
  assert.equal(f.profile().stats.runOnlineMs,3607000);assert.equal(f.profile().stats.offlineMs,23000);
  f.m.stop(id);f.advance(1234);f.m.start(id);f.spawn();
  assert.equal(f.profile().stats.runOnlineMs,0);assert.equal(f.profile().stats.onlineMs,3607000);
 });
 test(edition+' preserves the live timer and unresolved maintenance across worker restart and backup',t=>{
  const f=fixture(t,edition);f.spawn();f.next();f.message(blocked);
  const stale=f.pending()[0];f.advance(7100);
  const before=f.profile().stats.runOnlineMs;
  f.restart();f.advance(3600000);f.spawn();stale.fn();
  assert.equal(f.profile().stats.maintenancePending,true);assert.equal(f.profile().stats.runOnlineMs,before);
  f.next();f.move(400);
  assert.equal(f.profile().stats.maintenancePending,false);
  assert.doesNotMatch(fs.readFileSync(f.ledger.file,'utf8'),/farm|command|example|position|\b400\b/i);
 });
 test(edition+' ignores other players and stops retries on an edited destination',t=>{
  const f=fixture(t,edition);const bot=f.spawn();f.next();
  if(edition==='java')bot.emit('messagestr',blocked,'chat',null,'player');
  else bot.emit('text',{type:'chat',source_name:'Someone',message:blocked});
  assert.equal(f.pending().length,0);f.message(blocked);const stale=f.pending()[0];
  f.m.update(id,{homeCommand:'/home new'});stale.fn();
  assert.equal(f.pending().length,0);assert.deepEqual(f.sent,['/home farm']);
  assert.equal(f.profile().stats.maintenancePending,false);
 });
 test(edition+' disabling recovery, Stop and a manual home never replay a stale retry',t=>{
  for(const what of ['disable','stop','manual']){
   const f=fixture(t,edition);f.spawn();f.next();f.message(blocked);const stale=f.pending()[0];
   if(what==='disable')f.m.update(id,{homeCommand:''});
   if(what==='stop')f.m.stop(id);
   if(what==='manual')f.m.send(id,'/home different');
   stale.fn();assert.equal(f.pending().length,0);
   assert.equal(f.sent.length,what==='manual'?2:1);
   assert.equal(f.profile().stats.maintenancePending,false);
  }
 });
 test(edition+' old session events and timers cannot target the replacement client',t=>{
  const f=fixture(t,edition);const old=f.spawn();f.next();f.message(blocked);
  const stale=f.pending()[0];f.kick();f.next(5000);f.spawn();stale.fn();
  old.emit('messagestr',open,'system');old.emit('text',{message:open});
  assert.equal(f.sent.length,1);f.next();f.message('Home not found');
  assert.equal(f.pending().length,0);assert.equal(f.sent.length,2);
  assert.equal(f.profile().stats.homePhase,'attention');
 });
}
test('silent maintenance keeps one slow timer and an end notice advances it',t=>{
 const f=fixture(t);f.spawn();f.next();f.message(blocked);f.next(30000);
 for(const wait of [30000,60000,120000])f.next(wait);
 assert.equal(f.sent.length,5);assert.equal(f.pending().length,1);assert.equal(f.pending()[0].ms,120000);
 f.message(open);f.next(5000);f.move(500);assert.equal(f.pending().length,0);
});
test('unknown recovery commands stay one-shot even if the server reports maintenance',t=>{
 const f=fixture(t,'java','/pay Example 50');f.spawn();f.next();f.message(blocked);f.message(open);
 assert.equal(f.pending().length,0);assert.equal(f.sent.length,1);
});
test('Bedrock command output, titles and self movement work without experimental input',t=>{
 const f=fixture(t,'bedrock');f.m.stop(id);f.m.update(id,{bedrockInput:false});f.m.start(id);
 const c=f.spawn();f.next();c.emit('command_output',{output:[{message_id:'error',parameters:[blocked]}]});
 c.emit('set_title',{text:'Maintenance is over'});f.next(5000);
 c.emit('move_player',{runtime_id:555n,position:{...pos,x:999}});
 assert.equal(f.pending().length,1);f.move(200);assert.equal(f.pending().length,0);
});
test('Java action bar reads NBT and detects a previously failed maintenance login',t=>{
 const f=fixture(t);f.kick('Server is under maintenance');f.next(5000);
 const c=f.spawn();f.next();assert.equal(f.profile().stats.homePhase,'verifying');
 c._client.emit('packet',{text:{type:'string',value:blocked}},{name:'set_action_bar_text'});
 assert.equal(f.profile().stats.homePhase,'waiting');f.next(30000);
 f.message('Teleported to home farm!');assert.equal(f.pending().length,0);
});
test('timer checkpoint excludes downtime and does not double count the current connection',t=>{
 const f=fixture(t,'java','');f.spawn();f.advance(31000);
 Health.inspect(f.m,f.session());assert.equal(f.ledger.pending()[id].runOnlineMs,31000);
 f.advance(29000);Health.inspect(f.m,f.session());
 assert.equal(f.profile().stats.runOnlineMs,60000);assert.equal(f.ledger.pending()[id].runOnlineMs,31000);
 f.restart();f.spawn();assert.equal(f.profile().stats.runOnlineMs,60000);
 f.advance(15000);f.kick();assert.equal(f.ledger.pending()[id].runOnlineMs,75000);
});
test('GUI selection remains manual and no duplicate click or command is submitted',t=>{
 const f=fixture(t,'bedrock','/home');const c=f.spawn();f.next();f.message(blocked);f.next(30000);
 c.emit('modal_form_request',{form_id:7,data:'{"type":"form","title":"Homes","buttons":[{"text":"Choose a home"}]}'});
 f.next(30000);assert.equal(f.profile().stats.homePhase,'menu');assert.equal(f.pending().length,0);
 assert.equal(f.sent.length,2);assert.equal(f.profile().gameMenu.title,'Homes');
});
test('maintenance wording distinguishes notices and ongoing work from reopening',()=>{
 for(const s of ['Maintenance is not over','Maintenance ends in 10 minutes','Maintenance still active','Maintenance is not yet complete'])assert.equal(classify(s),'blocked',s);
 for(const s of ['This server will be in maintenance','Maintenance scheduled for 8pm','Maintenance begins in 30 seconds'])assert.equal(classify(s),'notice',s);
 for(const s of ['§aMaintenance complete','Maintenance finished','The realm has reopened','This server is now back online'])assert.equal(classify(s),'open',s);
});
test('a late successful teleport during a maintenance delay cancels the outstanding request',t=>{
 const f=fixture(t);f.spawn();f.next();f.message(blocked);
 const stale=f.pending()[0];f.move(900);stale.fn();
 assert.equal(f.sent.length,1);assert.equal(f.pending().length,0);assert.equal(f.profile().stats.homePhase,'done');
});
test('an announcement near a disconnect arms verification after login, with no forced logout',t=>{
 const f=fixture(t);f.spawn();f.next();f.move(800);f.message('Maintenance starts in 1 minute');
 assert.equal(f.pending().length,0);assert.equal(f.profile().status,'ONLINE');
 f.kick('Connection reset');f.next(5000);f.spawn();f.next();
 assert.equal(f.profile().stats.homePhase,'verifying');
 f.message('You have been teleported to your home');
 assert.equal(f.pending().length,1);f.move(800);
 assert.equal(f.pending().length,0);
});
test('maintenance before spawn arms verification and retry-soon wording still signals an outage',t=>{
 const f=fixture(t);
 f.message('The server is in maintenance. Please try again soon.');
 f.spawn();f.next();assert.equal(f.profile().stats.maintenancePending,true);
 f.message(open);f.next(5000);f.message('You have been teleported.');
 assert.equal(f.sent.length,2);assert.equal(f.pending().length,0);
});
test('maintenance affecting one bot never submits a command on a second account',t=>{
 const f=fixture(t);
 const store=f.store.read(),second='22222222-2222-4222-8222-222222222222';
 store.accounts.push({...store.accounts[0],email:'second@example.invalid',id:second,homeCommand:'/home other'});
 f.store.write(store);
 f.spawn();f.next();
 const first=f.client();f.m.start(second);f.client().emit('spawn');f.next();
 first.emit('messagestr',blocked,'system');f.next(30000);
 assert.deepEqual(f.sent,['/home farm','/home other','/home farm']);
 assert.equal(f.m.stat(second).maintenancePending,false);
});
for(const edition of ['java','bedrock']){
 test(edition+' verifies the saved home even without a maintenance notice and stops on teleport',t=>{
  const f=fixture(t,edition,'/home 3');f.spawn();f.next();
  const tick=ms=>{f.advance(ms);Health.inspect(f.m,f.session());};
  assert.equal(f.profile().stats.homePhase,'verifying');tick(29000);assert.equal(f.sent.length,1);
  tick(1000);assert.deepEqual(f.sent,['/home 3','/home 3']);f.move(500);tick(65000);
  assert.equal(f.profile().stats.homePhase,'done');assert.equal(f.sent.length,2);
 });
 test(edition+' a manual matching destination replaces the initial timer and verifies cancellation and cooldown',t=>{
  const f=fixture(t,edition,'/home 3');f.spawn();const old=f.pending()[0];f.m.send(id,'/home 3');old.fn();
  assert.equal(f.sent.length,1);f.message('Teleport cancelled');f.message('You must wait 42 seconds');
  f.advance(30000);Health.inspect(f.m,f.session());assert.equal(f.sent.length,1);
  f.advance(14000);Health.inspect(f.m,f.session());assert.equal(f.sent.length,2);
  f.message('You have been teleported to your home');assert.equal(f.profile().stats.homePhase,'done');
 });
 test(edition+' no retries after permission denial, manual destination override or Stop',t=>{
  for(const action of ['error','edit','manual','stop']){
   const f=fixture(t,edition,'/home 3');f.spawn();f.next();const old=f.session();
   if(action==='error')f.message('You do not have permission.');
   if(action==='edit')f.m.update(id,{homeCommand:'/home new'});
   if(action==='manual')f.m.send(id,'/home other');
   if(action==='stop')f.m.stop(id);
   f.advance(31000);Health.inspect(f.m,old);assert.equal(f.sent.length,action==='manual'?2:1);
   if(action==='error')assert.equal(f.profile().stats.homePhase,'attention');
  }
 });
 test(edition+' a pending random-location search defers home and its movement cannot prove arrival',t=>{
  const f=fixture(t,edition,'/home 3');f.spawn();f.advance(20000);f.message('§r§fFinding random location');f.next();
  assert.equal(f.sent.length,0);f.move(120);f.next();assert.equal(f.sent.length,1);
  f.message('Finding random location');f.move(700);assert.notEqual(f.profile().stats.homePhase,'done');
  f.advance(32000);Health.inspect(f.m,f.session());assert.equal(f.sent.length,2);
  f.move(111);assert.equal(f.profile().stats.homePhase,'done');
 });
}
test('ordinary Bedrock walking, unrelated output and world changes cannot confirm a home teleport',t=>{
 const f=fixture(t,'bedrock','/home 3');const c=f.spawn();f.next();
 c.emit('command_output',{origin:{request_id:'unrelated'},output:[{message_id:'Successfully teleported'}]});
 c.emit('move_player',{runtime_id:42n,mode:'normal',position:{x:50,y:60,z:1}});
 c.emit('change_dimension',{position:{x:300,y:65,z:300}});
 assert.equal(f.profile().stats.homePhase,'verifying');
 f.message('Home 3 not found');assert.equal(f.profile().stats.homePhase,'attention');
});

for(const edition of ['bedrock','java']){
 test(edition+' long freeze, late disconnect, random spawn, silent maintenance and eventual return',t=>{
  const f=fixture(t,edition,'/home 3');
  f.spawn();f.next();f.move(1000);f.message(blocked);
  for(let i=0;i<60;i++){f.advance(30000);Health.inspect(f.m,f.session());}
  assert.equal(f.clients.length,1);assert.equal(f.sent.length,1);assert.equal(f.pending().length,0);
  f.kick('Connection closed');f.next(5000);f.spawn();
  assert.equal(f.profile().stats.maintenancePending,true);
  f.message('Finding a random location');f.move(-4000);
  f.next();assert.equal(f.sent.length,2);assert.equal(f.profile().stats.homePhase,'verifying');
  for(const delay of [30000,60000,120000,...Array(32).fill(120000)]){
   f.next(delay);Health.inspect(f.m,f.session());
   assert.equal(f.profile().stats.maintenancePending,true);
   assert.equal(f.clients.length,2);
  }
  assert.ok(f.sent.every(c=>c==='/home 3'));
  const old=f.pending()[0],n=f.sent.length;
  // The server silently unfreezes, then this profile returns to its farm.
  f.move(1000);old.fn();f.message(open);f.message(open);
  f.advance(600000);Health.inspect(f.m,f.session());
  assert.equal(f.sent.length,n);assert.equal(f.pending().length,0);
  assert.equal(f.profile().stats.homePhase,'done');assert.equal(f.ledger.pending()[id].maintenancePending,false);
  assert.doesNotMatch(JSON.stringify(f.profile()),/4000\.0|homePosition|origin|lastHomes/);
 });
 test(edition+' silent random relocation on rejoin arms recovery even without a maintenance notice',t=>{
  const f=fixture(t,edition);f.spawn();f.next();f.move(800);
  f.kick();f.next(5000);f.spawn();f.next();
  assert.equal(f.profile().stats.maintenancePending,true);
  f.next(30000);f.next(60000);f.next(120000);const old=f.pending()[0];
  f.message('§aReturned to your home!');assert.equal(f.pending().length,1);f.move(800);old.fn();
  assert.equal(f.pending().length,0);assert.equal(f.profile().stats.homePhase,'done');
 });
 test(edition+' a random-location notice on reconnect survives an unknown prior location',t=>{
  const f=fixture(t,edition);f.spawn();f.kick();f.next(5000);f.spawn();
  f.message('You have been randomly teleported.');f.move(456);
  f.next();assert.equal(f.sent.length,1);assert.equal(f.profile().stats.maintenancePending,true);
  f.message('Finding random location');f.move(789);
  assert.notEqual(f.profile().stats.homePhase,'done');
  f.next();f.move(523);assert.equal(f.pending().length,0);assert.equal(f.sent.length,2);
 });
 test(edition+' rejoining at the previous AFK spot skips a redundant saved home and never publishes coordinates',t=>{
  const f=fixture(t,edition);f.spawn();f.next();f.move(546789);
  f.message(blocked);f.kick();f.next(5000);f.spawn();f.move(546790);
  f.next();assert.deepEqual(f.sent,['/home farm']);assert.equal(f.pending().length,0);
  assert.equal(f.profile().stats.maintenancePending,false);
  assert.doesNotMatch(JSON.stringify(f.m.snapshot())+fs.readFileSync(f.ledger.file,'utf8'),/54678[9]|546790/);
  f.m.stop(id);f.m.start(id);f.spawn();f.move(546789);f.next();assert.equal(f.sent.length,2);
 });
 test(edition+' short home teleport stops the very first attempt and clears the command watch',t=>{
  const f=fixture(t,edition);f.spawn();f.next();f.move(13);
  for(const t of [30000,60000,120000]){f.advance(t);Health.inspect(f.m,f.session());}
  assert.equal(f.sent.length,1);assert.equal(f.profile().stats.homePhase,'done');
  assert.equal(f.session().commands?.pending.length||0,0);
 });
 test(edition+' stop, edit, denial and manual spawn cancel a long silent recovery',t=>{
  for(const action of ['stop','edit','denial','spawn']){
   const f=fixture(t,edition);f.spawn();f.next();f.message(blocked);
   for(const d of [30000,30000,60000,120000])f.next(d);
   const old=f.pending()[0];
   if(action==='stop')f.m.stop(id);
   if(action==='edit')f.m.update(id,{homeCommand:'/home other'});
   if(action==='denial')f.message('Home farm does not exist');
   if(action==='spawn')f.m.send(id,'/spawn');
   const n=f.sent.length;old.fn();f.message(open);
   assert.equal(f.pending().length,0);assert.equal(f.sent.length,n);
  }
 });
 test(edition+' a silent saved home escalates even without maintenance text',t=>{
  const f=fixture(t,edition);f.spawn();f.next();
  f.advance(30000);f.session().home.tick();assert.equal(f.sent.length,2);
  f.advance(60000);f.session().home.tick();
  assert.equal(f.profile().stats.maintenancePending,true);assert.equal(f.sent.length,3);
  f.next(120000);assert.equal(f.sent.length,4);f.move(150);assert.equal(f.pending().length,0);
 });
}
test('Bedrock position resets, corrections and large individual jumps cancel a pending retry',t=>{
 for(const type of ['reset',1,'normal','prediction']){
  const f=fixture(t,'bedrock');const b=f.spawn();f.next();f.message(blocked);
  const old=f.pending()[0],point={x:804,y:65,z:0};
  if(type==='prediction')b.emit('correct_player_move_prediction',{prediction_type:'player',position:point});
  else b.emit('move_player',{runtime_id:42n,mode:type,position:point});
  old.fn();assert.equal(f.sent.length,1);assert.equal(f.profile().stats.homePhase,'done');
 }
});
test('Java reads a live entity jump at the retry deadline even when forcedMove was absent',t=>{
 const f=fixture(t);const c=f.spawn();f.next();f.message(blocked);
 c.entity.position={x:450,y:60,z:0};f.next(30000);
 assert.equal(f.sent.length,1);assert.equal(f.profile().stats.homePhase,'done');
});
test('new system text patterns distinguish destination, warmup, RTP and unsuccessful teleports',()=>{
 for(const s of ['You were returned to your home 3','Already at that location','Warp teleport completed','commands.teleport.success.location'])
  assert.equal(classify(s),'success',s);
 for(const s of ['Finding a random location','Randomly teleported!','You were teleported to a random location','RTP complete'])
  assert.equal(classify(s),'diverted',s);
 assert.equal(classify('Could not teleport you to home'),'delay');
 for(const text of ['Teleporting to your home in 3 seconds','You will be teleported to your home in 15 seconds','You are being teleported to your home'])assert.equal(classify(text),'',text);
});

test('a frozen Bedrock bot stays connected even if two manual menu requests go unanswered',t=>{
 const f=fixture(t,'bedrock');f.spawn();f.next();f.move(200);f.message(blocked);
 f.m.send(id,'/settings');f.advance(6000);f.m.send(id,'/settings');
 f.advance(25000);Health.inspect(f.m,f.session());
 assert.equal(f.clients.length,1);assert.equal(f.pending().length,0);
 assert.equal(f.profile().status,'ONLINE');f.message(open);assert.equal(f.pending().length,0);
});

// Drive real reconnect timers and the 5-second health checks together. Only
// ordinary incoming packets continue, with no maintenance or recovery reply.
for(const edition of ['java','bedrock']){
 for(const marked of [false,true])test(edition+(marked?' marked':' unmarked')+' five hours at RTP, silent commands, worker restart and return without any end notice',t=>{
  const f=fixture(t,edition,'/home');
  f.spawn();f.next();f.move(546789);if(marked)f.m.farm(id,'mark');
  f.advance(35000);Health.inspect(f.m,f.session());
  assert.equal(f.profile().stats.farmLearned,!marked);
  f.kick('Connection closed');f.next(5000);f.spawn();f.move(-925);
  let restarts=0,previous=f.m.now(),longest=0,attempts=f.sent.length;
  for(let tick=1;tick<=3600;tick++){
   f.advance(5000);
   if(tick===1300){f.restart();restarts++;}
   const due=f.pending().filter(h=>h.due<=f.m.now());
   assert.ok(due.length<=1);if(due.length)f.next();
   if(f.session().status==='CONNECTING'){f.spawn();f.move(-925);}
   if(f.session().status==='ONLINE'){
    if(tick===9||tick===1330){
     assert.equal(f.profile().stats.farmLearned,!marked);
     f.move(60100);f.message('You have been teleported!');
     assert.notEqual(f.profile().stats.homePhase,'done');
    }
    Health.inspect(f.m,f.session());
   }
   if(f.sent.length!==attempts){
    attempts=f.sent.length;longest=Math.max(longest,f.m.now()-previous);previous=f.m.now();
   }
   assert.ok(f.pending().length<=1);
   assert.ok(f.m.now()-previous<160000,'home loop stopped at tick '+tick);
  }
  assert.equal(restarts,1);assert.ok(attempts>120&&attempts<260);
  assert.ok(f.clients.length>4&&f.clients.length<25);
  assert.ok(longest<=155000);assert.ok(f.sent.every(s=>s==='/home'));
  assert.equal(f.profile().stats.farmMarked,marked);
  assert.doesNotMatch(JSON.stringify(f.m.snapshot())+fs.readFileSync(f.ledger.file,'utf8'),/\b546789\b|\b60100\b/);
  if(f.session().status==='RECONNECT_WAIT'){f.next();f.spawn();}
  if(f.session().home.sentAt==null)f.next();
  f.move(546789);
  assert.equal(f.pending().length,0);assert.equal(f.profile().stats.homePhase,'done');
  const total=f.sent.length;
  for(let n=0;n<180;n++){f.advance(5000);Health.inspect(f.m,f.session());}
  assert.equal(f.sent.length,total);assert.equal(f.profile().stats.maintenancePending,false);
 });
 test(edition+' an unmarked first login with no prior location keeps checking for five hours',t=>{
  const f=fixture(t,edition,'/home 3');f.spawn();f.next();
  let last=f.m.now(),count=f.sent.length;
  for(let n=0;n<3600;n++){
   f.advance(5000);
   if(f.pending()[0]?.due<=f.m.now())f.next();
   if(f.session().status==='CONNECTING')f.spawn();
   Health.inspect(f.m,f.session());
   if(count!==f.sent.length){last=f.m.now();count=f.sent.length;}
   assert.ok(f.pending().length<=1);assert.ok(f.m.now()-last<160000);
  }
  assert.ok(count>120&&count<260);assert.equal(f.profile().stats.farmLearned,false);
  if(f.session().status==='RECONNECT_WAIT'){f.next();f.spawn();}
  if(f.session().home.sentAt==null)f.next();
  f.move(6789);assert.equal(f.pending().length,0);
  f.advance(35000);Health.inspect(f.m,f.session());
  assert.equal(f.profile().stats.farmLearned,true);
  f.m.farm(id,'clear');assert.equal(f.ledger.pending()[id].farmMark,undefined);
 });
 test(edition+' a lost retry callback is replaced by the health clock and stale delivery is harmless',t=>{
  const f=fixture(t,edition);f.spawn();f.next();f.message(blocked);
  const lost=f.pending()[0];f.advance(36000);Health.inspect(f.m,f.session());
  assert.equal(f.sent.length,2);lost.fn();assert.equal(f.sent.length,2);
  f.move(111);assert.equal(f.pending().length,0);
 });
 test(edition+' a delayed RTP event after an apparent success starts a new verification',t=>{
  const f=fixture(t,edition);f.spawn();f.next();f.move(808);f.message('You were teleported to a random location');
  assert.equal(f.pending().length,1);f.next(30000);assert.equal(f.sent.length,2);
  f.move(400);assert.equal(f.profile().stats.homePhase,'done');
  f.m.send(id,'/rtp');f.message('Finding random location');f.move(-300);
  f.advance(65000);Health.inspect(f.m,f.session());assert.equal(f.pending().length,0);
 });
 test(edition+' the marked AFK destination rejects wrong jumps and survives a worker restart',t=>{
  const f=fixture(t,edition);f.spawn();f.move(50890);f.m.farm(id,'mark');
  assert.equal(f.pending().length,0);f.restart();f.spawn();f.next();
  f.move(18900);f.message('You have been teleported to your home!');
  assert.equal(f.pending().length,1);f.move(50891);
  assert.equal(f.pending().length,0);assert.equal(f.profile().stats.homePhase,'done');
  f.move(-400);Health.inspect(f.m,f.session());f.advance(30000);Health.inspect(f.m,f.session());
  f.next(5000);assert.equal(f.sent.length,2);
  f.m.update(id,{homeCommand:'/home other'});assert.equal(f.profile().stats.farmMarked,false);
  assert.equal(f.ledger.pending()[id].farmMark,undefined);
 });
 test(edition+' switching out of a lobby with no home command available keeps recovery armed',t=>{
  const f=fixture(t,edition);f.spawn();f.kick('Maintenance');f.next();f.spawn();f.next();
  f.message('Unknown command');f.next(120000);assert.equal(f.sent.length,2);
  f.message('You do not have permission');assert.equal(f.pending().length,0);
  f.m.farm(id,'retry');assert.equal(f.sent.length,3);
  f.m.stop(id);assert.equal(f.pending().length,0);
 });
}
test('dashboard farm controls only accept deliberate actions and never expose the location',async t=>{
 const f=fixture(t,'bedrock');f.spawn();f.move(54321);
 const server=require('../src/server').buildServer({store:f.store,manager:f.m});
 server.listen(0,'127.0.0.1');await require('node:events').once(server,'listening');t.after(()=>server.close());
 const url='http://127.0.0.1:'+server.address().port+'/api/accounts/'+id+'/farm';
 const post=action=>fetch(url,{method:'POST',headers:{'content-type':'application/json','x-dashboard-request':'1'},body:JSON.stringify({action})});
 assert.equal((await post('invalid')).status,400);
 assert.deepEqual(await (await post('mark')).json(),{ok:true,marked:true});
 assert.equal(f.profile().stats.farmMarked,true);assert.equal(f.pending().length,0);
 assert.deepEqual(await (await post('clear')).json(),{ok:true,marked:false});
 assert.equal(f.profile().stats.farmMarked,false);
 assert.equal((await post('retry')).status,200);
 assert.deepEqual(f.sent,['/home farm']);assert.equal(f.pending().length,1);
 f.m.stop(id);assert.equal((await post('mark')).status,400);
});
for(const edition of ['java','bedrock'])test(edition+' unrelated menu and permission reply do not cancel silent home recovery',t=>{
 const f=fixture(t,edition,'/home 3');f.spawn();f.kick();f.next();const c=f.spawn();f.next();
 f.advance(7000);f.m.send(id,'/settings');f.message('You do not have permission');
 if(edition==='java'){c.currentWindow={};c.emit('windowOpen');}
 else c.emit('modal_form_request',{form_id:5,data:'{"type":"form","title":"Settings","buttons":[]}'});
 f.next();assert.equal(f.profile().stats.homePhase,'deferred');
 if(edition==='java'){c.currentWindow=null;c.emit('windowClose');}
 else f.session().gameForm=null;
 f.next(5000);assert.deepEqual(f.sent,['/home 3','/settings','/home 3']);
 f.move(123);assert.equal(f.pending().length,0);assert.equal(f.profile().stats.homePhase,'done');
});
