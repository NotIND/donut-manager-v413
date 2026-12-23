'use strict';
const rad=Math.PI/180;
const wrap=y=>((y+180)%360+360)%360-180;
function saved(value){
 if(value==null)return null;
 if(!Number.isFinite(value.yaw)||!Number.isFinite(value.pitch)||Math.abs(value.pitch)>90||Math.abs(value.yaw)>360)
  throw Error('Choose a valid head direction.');
 return {yaw:wrap(value.yaw),pitch:value.pitch};
}
function current(s){
 if(!s||s.status!=='ONLINE')return null;
 const bed=s.edition==='bedrock',e=bed?s.worldView:s.client?.entity;
 if(!e||bed&&!e.p||![e.yaw,e.pitch].every(Number.isFinite))return null;
 return {yaw:wrap(bed?e.yaw:180-e.yaw/rad),pitch:Math.max(-90,Math.min(90,bed?e.pitch:-e.pitch/rad))};
}
function apply(m,s){
 if(!s||s.status!=='ONLINE'||m.sessions.get(s.id)!==s||s.stopping)return false;
 const head=s.head;
 if(s.edition==='bedrock'){
  if(!s.inputController)return !head;
  return s.inputController.look(head);
 }
 if(!head)return true;
 const client=s.client;
 if(!client?.entity||typeof client.look!=='function')return false;
 const failed=()=>{
  if(m.sessions.get(s.id)===s&&s.head===head&&s.status==='ONLINE')
   m.log(s.id,'Head direction saved. Could not apply it to the current Java player.','warning');
 };
 try{
  Promise.resolve(client.look(wrap(180-head.yaw)*rad,-head.pitch*rad,true)).catch(failed);
  return true;
 }catch{failed();return false;}
}
function restore(m,s){
 clearTimeout(s.lookTimer);
 if(!s.head)return;
 s.lookTimer=setTimeout(()=>apply(m,s),350);
 s.lookTimer.unref?.();
}
module.exports={saved,current,apply,restore};
