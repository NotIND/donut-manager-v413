'use strict';
// Per-profile recovery. Never edit account settings or send chat, movement,
// menu actions or credential requests. The manager owns the one reconnect timer.
const {radiusPacket,packetId}=require('./bedrock');
const Interactive=require('./bedrock-interactive');
const QUICK_MS=30000;
const STABLE_MS=90000;
const RESTORE_RETRY_MS=300000;
const MAX_SAFE_RADIUS=8;

function savedState(previous){
 const n=previous?.quick;
 return {
  ...(Number.isSafeInteger(previous?.commandResetAt)&&previous.commandResetAt>=0?{commandResetAt:previous.commandResetAt}:{}),
  quick:Number.isInteger(n)&&n>=0&&n<=6?n:0,
  passive:previous?.passive===true,
  longWait:previous?.longWait===true,
  ackFailed:previous?.ackFailed===true
 };
}

// A RakNet reason can be a numeric code or a library-specific string. Never
// persist arbitrary transport objects, addresses, packet bytes or auth details.
const transportReasons=new Map([
 ['connectionlost','connection lost'],['connectionclosed','connection closed'],
 ['disconnectionnotification','peer closed'],['connectionclosedbyremotepeer','peer closed'],
 ['closedbyremotepeer','peer closed'],['disconnected','disconnected'],
 ['timeout','timeout'],['timedout','timeout'],['connectiontimeout','timeout'],
 ['connectiontimedout','timeout'],['connectionattemptfailed','connection attempt failed'],
 ['remoteconnectionlost','connection lost'],['econnreset','ECONNRESET'],['etimedout','timeout']
]);
function transportReason(x){
 const raw=x?.reason??x?.code??x;
 if(Number.isInteger(raw)&&raw>=0&&raw<=65535)return 'code '+raw;
 if(typeof raw!=='string'||raw.length>100)return '';
 return transportReasons.get(raw.toLowerCase().replace(/[ _-]/g,'').replace(/^id/,''))||'';
}
function serverReason(m,s,p){
 if(!p)return '';
 const msg=typeof p==='string'?p:(p.message||p.filtered_message||p.reason);
 if(Number.isInteger(msg))return 'server code '+msg;
 if(!msg)return '';
 return m.safeReason(s.id,msg);
}

class BedrockRepair{
 constructor(manager,session,current,desired){
  this.m=manager;this.s=session;this.current=current;this.desired=desired;
  this.state=session.repairState;
  this.limited=this.state.quick>=2&&desired>MAX_SAFE_RADIUS;
  this.requests=0;
  this.lastRadiusAt=-Infinity;
  this.lastRequestAt=-Infinity;
  this.disposed=false;
 }
 get passive(){return this.state.passive;}
 get radius(){return this.limited?Math.min(this.desired,MAX_SAFE_RADIUS):Math.max(this.desired,this.passive?0:this.s.viewerDistance||0);}
 get label(){
  const parts=[];
  if(this.passive)parts.push('passive viewer');
  if(this.limited)parts.push('temporary '+this.radius+'-chunk view');
  if(this.state.quick)parts.push(this.s.status==='RECONNECT_WAIT'?'reconnecting after a short session':'checking connection stability');
  return parts.join(' · ');
 }
 log(message){this.m.log(this.s.id,'[Bedrock AutoFix] '+message,'warning');}
 attach(){
  const c=this.s.client;
  this.onTransport=reason=>{
   if(this.current()&&!this.disposed)this.transport=transportReason(reason);
  };
  const tap=()=>{
   const net=c.connection?.raknet;
   if(this.disposed||!net?.prependListener||!net?.removeListener||net===this.net||!this.current())return;
   this.net?.removeListener('disconnect',this.onTransport);
   this.net=net;
   // The pinned library closes the client before emitting close, without
   // forwarding this reason. Observe it before the library consumes it.
   net.prependListener('disconnect',this.onTransport);
  };
  tap();
  c.once('session',tap);c.once('join',tap);
  c.once('start_game',p=>{
   if(!this.current())return;
   tap();this.started=p?.runtime_entity_id!=null;
   if(this.s.spawned)this.finishLoading();
  });
  c.on('disconnect',p=>{
   if(this.current())this.server=serverReason(this.m,this.s,p);
  });
  c.on('packet',packet=>{
   if(!this.current())return;
   const name=packet?.data?.name;
   if(typeof name==='string'&&/^[a-z][a-z_0-9]{0,46}$/.test(name))this.lastPacket=name;
  });
  c.viewDistance=this.radius;
  const queue=c.queue;
  c.queue=(name,params)=>{
   if(c._closed||this.disposed||!this.current())return;
   if(this.s.status==='ONLINE'&&['modal_form_response','container_close','item_stack_request'].includes(name)){
    return Interactive.submit(this.m,this.s,name,params,true,queue);
   }
   if(name!=='request_chunk_radius')return queue.call(c,name,params);
   // bedrock-protocol also queues a delayed request after resource packs.
   // Use the latest saved/effective radius, including during the join race.
   const radius=this.radius,now=this.m.now();
   if(this.s.wireView===radius&&now-this.lastRadiusAt<2500)return;
   params=radiusPacket(radius);
   let result;
   if(this.s.status==='ONLINE'&&c.onTick&&Array.isArray(c.sendIds)){
    const sent=Interactive.submit(this.m,this.s,name,params,true,queue);
    this.s.viewWrite=sent.observed?'RakNet':'Queued';
   }else{
    result=queue.call(c,name,params);
    this.s.viewWrite='Queued';
   }
   if(this.current()){this.lastRadiusAt=now;this.s.wireView=radius;}
   return result;
  };
 }
 setRadius(n,manual=false){
  const c=this.s.client;
  if(manual){this.limited=false;this.restoredAt=null;this.state.longWait=false;this.state.quick=0;}
  this.desired=n;
  c.viewDistance=this.radius;
  const w=this.s.worldView;
  if(w?.outer?.size)for(const [key,col] of w.outer)if(!w.inRange(col.x,col.z))w.removeFar(key);
  c.queue('request_chunk_radius',radiusPacket(this.radius));
 }
 finishLoading(){
  // A single normal load-end acknowledgement on the first diagnostic retry.
  // Never repeat it in this session, guess a screen ID or interfere with the
  // protocol's existing initialization and network latency replies.
  const c=this.s.client;
  if(!this.started||!this.current()||!this.s.spawned||this.acked||
     this.state.quick!==1||this.state.ackFailed||!c?.serializer?.createPacketBuffer)return;
  try{
   const params={type:2};
   const packet=c.serializer.createPacketBuffer({name:'serverbound_loading_screen',params});
   this.ackPacketId=packetId(packet);
   if(!this.ackPacketId)throw Error();
   // Validate against the installed version's schema before sending. Some
   // serializers return bytes even if the packet name is unknown.
   if(c.deserializer?.parsePacketBuffer){
    const decoded=c.deserializer.parsePacketBuffer(packet)?.data;
    if(decoded?.name!=='serverbound_loading_screen'||decoded.params?.type!==2)throw Error();
   }
   this.acked=true;
   c.queue('serverbound_loading_screen',params);
   if(this.current())this.log('Sent one loading-complete acknowledgement on the retry.');
  }catch{
   this.state.ackFailed=true;
   this.log('Loading acknowledgement unavailable. Keeping normal protocol initialization.');
  }
 }
 viewerRequest(count){this.requests+=count;this.lastRequestAt=this.m.now();}
 pauseViewer(reason){
  if(this.passive||this.disposed)return;
  this.state.passive=true;
  this.m.checkpoint(this.s);
  this.log('Using server-supplied terrain for this run because '+reason+'.');
 }
 violation(packet){
  const code=packet?.packet_id;
  if(code===0xaf&&this.requests)this.pauseViewer('the server reported a terrain packet violation');
  if(this.acked&&code===this.ackPacketId)this.state.ackFailed=true;
  return 'Bedrock server reported a packet violation.'+(Number.isInteger(code)?' Packet ID '+code+'.':'');
 }
 onClose(reason){
  const s=this.s,now=this.m.now();
  const transport=this.transport||transportReason(reason);
  const age=s.since==null?null:Math.max(0,now-s.since);
  const detail=[age==null?'before spawn':(age/1000).toFixed(1)+'s online'];
  if(transport)detail.push('RakNet '+transport);
  if(this.lastPacket)detail.push('last packet '+this.lastPacket);
  if(Number.isFinite(s.lastPacketAt))detail.push('idle '+(Math.max(0,now-s.lastPacketAt)/1000).toFixed(1)+'s');
  detail.push('chunks '+s.receivedChunks,'viewer requests '+this.requests);
  if(this.server)return 'Bedrock server disconnect: '+this.server+' ('+detail.join(', ')+').';
  if(age!=null&&!s.home?.stat?.maintenancePending){
   if(now-this.lastRequestAt<=15000)this.pauseViewer('a connection closed shortly after a terrain request');
   const afterRestore=this.restoredAt!=null&&now-this.restoredAt<=QUICK_MS;
   if(age<=QUICK_MS||afterRestore){
    if(this.acked)this.state.ackFailed=true;
    this.state.quick=afterRestore?2:Math.min(6,this.state.quick+1);
    if(afterRestore)this.state.longWait=true;
    s.failures=Math.max(s.failures,this.state.quick-1);
    if(this.state.quick===1)this.log('Short connection. Starting a clean client on the same route.');
    if(this.state.quick===2&&this.desired>MAX_SAFE_RADIUS){
     this.log('Temporarily requesting 8 chunks on retry. Saved distance stays at '+this.desired+'.');
    }
    if(this.state.quick===4)this.log('Repeated early closes persist. Check the server and selected route. Reconnect remains active.');
   }else if(!this.limited||age>=(this.state.longWait?RESTORE_RETRY_MS:STABLE_MS)){
    this.state.quick=0;
    this.state.longWait=false;
   }
  }
  return 'Bedrock connection closed ('+detail.join(', ')+').';
 }
 check(){
  const s=this.s,now=this.m.now();
  if(now<(this.restoreRetryAt??0)||!this.state.quick||!this.current()||s.status!=='ONLINE'||s.since==null||
     now-s.since<(this.state.longWait?RESTORE_RETRY_MS:STABLE_MS)||now-s.lastPacketAt>15000)return;
  if(this.limited){
   this.limited=false;
   try{
    this.setRadius(this.desired);
    if(!this.current())return;
    this.restoredAt=now;
    this.log('Stable connection. Restored the saved '+this.desired+'-chunk view.');
   }catch{
    this.limited=true;
    if(s.client)s.client.viewDistance=this.radius;
    this.state.longWait=true;
    this.log('Could not restore the saved view. Rechecking after five minutes.');
    this.restoreRetryAt=now+RESTORE_RETRY_MS;
    return;
   }
  }else this.log('Connection stable. Normal retry timing restored.');
  this.state.quick=0;
  this.state.longWait=false;
  this.m.checkpoint(s);
 }
 dispose(){
  this.disposed=true;
  this.net?.removeListener('disconnect',this.onTransport);this.net=null;
 }
}
module.exports={BedrockRepair,savedState,transportReason,serverReason};
