'use strict';
// Receiving public chat does not demonstrate that a command reached the
// server. Monitor only commands that normally result in a menu or travel.
const {eligible}=require('./maintenance');
const {reasonText}=require('./diagnostics');
const EXPECT=20000,WINDOW=120000,COOLDOWN=300000;
function dimensionAck(id){
 const zero={x:0,y:0,z:0};
 return {runtime_entity_id:id,action:'dimension_change_ack',position:zero,result_position:zero,face:0};
}
class CommandWatch{
 constructor(m,s,current){
  this.m=m;this.s=s;this.current=current;
  this.pending=[];this.status='';this.lastDimension=null;
 }
 begin(command,params,retry=false){
  const travel=eligible(command);
  const settings=/^\/settings$/i.test(command);
  const menu=/^\/(?:shop|ah|auctionhouse|menu|warps|kits|rules|help|server|servers)$/i.test(command);
  if(!travel&&!settings&&!menu){
   // A new unrelated user action supersedes a pending settings request.
   this.pending=this.pending.filter(p=>p.travel);
   this.status='';return;
  }
  const record={at:this.m.now(),id:params.origin.request_id,travel,retry,settings};
  if(travel)this.s.home.lastRequestId=record.id;
  this.pending.push(record);
  if(this.pending.length>8)this.pending.shift();
  this.status=travel?'Waiting for teleport or menu.':menu?'Waiting for a server menu.':retry?
   'AutoFix requested the settings menu again. Waiting for the server.':'Waiting for the settings menu.';
  return record;
 }
 cancelTravel(){
  const count=this.pending.length;
  this.pending=this.pending.filter(p=>!p.travel);
  if(this.pending.length!==count)this.status='';
 }
 failed(record){
  if(!record)return;
  this.pending=this.pending.filter(p=>p!==record);
  this.status='Command could not be sent.';
 }
 reply(text,kind='all'){
  if(!this.current())return;
  if(kind==='travel')this.pending=this.pending.filter(p=>!p.travel);
  else this.pending=[];
  this.status=text;
 }
 output(p){
  const id=p?.origin?.request_id;
  const target=id?this.pending.find(a=>a.id===id):null;
  if(!target)return;
  // Either response settles a pair of settings requests. Late output from
  // another command cannot acknowledge a newer request.
  this.pending=this.pending.filter(a=>target.travel?a!==target:a.travel);
  this.status=target.travel?'Server replied. Checking the teleport.':
   'Server replied. Check chat if the menu does not open.';
 }
 feedback(message,result){
  if(!this.pending.length||!this.current())return;
  const msg=reasonText(message);
  if(result==='invalid')this.reply('The server rejected the command. Check chat.');
  if((result==='success'||result==='delay')&&this.pending.some(a=>a.travel))this.reply('Server replied to the teleport request.','travel');
  if(result==='blocked')this.reply('Server unavailable or in maintenance.');
  if(/^(?:you (?:do not|don't) have permission|unknown command|commands? (?:are |is )?disabled|you (?:cannot|can.t) use|please wait|you (?:must|need to) wait|try again in|too many commands|slow down|no permission|command (?:on )?cooldown|%?commands\.generic\.(?:permission|unknown|syntax))/i.test(msg))
   this.reply('The server declined or delayed the command. See chat.');
 }
 menu(){
  if(!this.current())return;
  if(this.pending.at(-1)?.travel||!this.pending.length)this.s.home?.menu();
  if(this.pending.length)this.reply('Menu received. Check the available options.');
 }
 attach(){
  const c=this.s.client;
  const on=(event,fn)=>c.on(event,p=>{if(this.current())fn(p||{});});
  on('start_game',p=>{this.entity=p.runtime_entity_id;});
  on('command_output',p=>this.output(p));
  on('container_open',p=>{
   if(Number(p.window_id)!==0&&this.s.bedContainer)this.menu();
  });
  on('change_dimension',p=>{
   const id=this.entity??c.entityId;
   if(id==null||!Number.isInteger(p.dimension)||!c.serializer?.createPacketBuffer)return;
   const name='player_action',params=dimensionAck(id);
   const stamp=p.dimension+'/'+p.loading_screen_id;
   if(this.lastDimension?.stamp===stamp&&this.m.now()-this.lastDimension.at<3000)return;
   try{
    const bytes=c.serializer.createPacketBuffer({name,params});
    if(!Buffer.isBuffer(bytes)||!bytes.length)throw Error();
    if(c.deserializer?.parsePacketBuffer){
     const ack=c.deserializer.parsePacketBuffer(bytes)?.data;
     if(ack?.name!==name||ack.params?.action!=='dimension_change_ack')throw Error();
    }
    this.lastDimension={stamp,at:this.m.now()};
    c.queue(name,params);
   }catch{this.m.log(this.s.id,'Dimension acknowledgement unavailable for this codec.','warning');}
  });
 }
 check(){
  const s=this.s,now=this.m.now();
  if(!this.current()||s.status!=='ONLINE'||!this.pending.length)return;
  if(s.gameForm||s.bedContainer||s.gameMenuBusy||s.home?.recentBlock()){
   this.reply('Waiting for the menu or maintenance recovery.');return;
  }
  // The separate home loop owns its unanswered travel commands. A
  // maintenance message from hours ago must not disable new menu checks.
  if(s.home?.stat?.maintenancePending){
   this.pending=this.pending.filter(a=>!a.travel);
   if(!this.pending.length)return;
  }
  this.pending=this.pending.filter(a=>now-a.at<=WINDOW);
  if(!this.pending.length){this.status='Request expired. Check the server response.';return;}
  const expired=this.pending.filter(a=>now-a.at>=EXPECT);
  if(!expired.length)return;
  if(this.pending.length!==expired.length&&expired.length<2)return;
  this.status='No command response detected. Check chat and server permissions.';
  if(s.home?.busyUntil>now)return;
  if(s.repairState.commandResetAt!=null&&now-s.repairState.commandResetAt<COOLDOWN){
   this.reply('Commands still unconfirmed. Check permissions, server status and the saved destination.');return;
  }
  // Only the literal menu opener can be requested again. Keep no user text.
  // Reuse the health clock so Stop, reconnect and old clients cannot race it.
  if(expired.length===1&&expired[0].settings&&!expired[0].retry){
   if(s.bedPending||s.home?.noticeUntil>=now&&!s.home.blocked||
      s.home?.nextAt!=null&&s.home.nextAt-now<EXPECT)return;
   expired[0].retry=true;
   try{this.m.sendBedrock(s,'/settings',true);}
   catch{if(this.current())this.reply('Settings request failed. Check Activity.');}
   return;
  }
  if(expired.length<2||expired.at(-1).at-expired[0].at<4000)return;
  s.repairState.commandResetAt=now;
  this.status='AutoFix is reconnecting this profile after repeated unanswered commands.';
  this.pending=[];
  this.m.drop(s,this.status);
 }
}
module.exports={CommandWatch,dimensionAck};
