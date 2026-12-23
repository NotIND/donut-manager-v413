'use strict';
// bedrock-protocol 3.61 batches queue() writes until its next onTick.
// Its sendMCPE catches sendReliable exceptions internally. Observe the
// synchronous handoff for this client and this call only. Never copy frames,
// re-encode an already sent batch, or treat a local write as a server reply.
function handoff(c,send){
 const net=c.connection;
 if(typeof net?.sendReliable!=='function'){send();return false;}
 const original=net.sendReliable;
 const own=Object.hasOwn(net,'sendReliable');
 let invoked=false,rejected=false;
 function interactive(frame){
  invoked=true;
  try{
   // Use the adapter's immediate priority on its normal reliable ordered channel.
   const result=original.call(this,frame,true);
   if(result===false)rejected=true;
   return result;
  }catch(e){rejected=true;throw e;}
 }
 net.sendReliable=interactive;
 try{send();}
 finally{
  if(net.sendReliable===interactive){
   if(own)net.sendReliable=original;
   else delete net.sendReliable;
  }
 }
 if(rejected||net.connected===false||c._closed||c.status===0)throw Error('Transport rejected send.');
 // The pinned client hands off synchronously. A different adapter might
 // defer delivery. Only require an immediate handoff on the known interface.
 if(!invoked&&typeof c.sendMCPE==='function'&&typeof c.onTick==='function')throw Error('Missing handoff.');
 return invoked;
}

function submit(m,s,name,params,forceQueue=false,queue=s.client.queue){
 const c=s.client;
 const direct=!forceQueue&&typeof c.write==='function'&&!c.sendQ?.length;
 let observed=false;
 try{
  if(direct)observed=handoff(c,()=>c.write(name,params));
  else{
   const count=c.sendQ?.length;
   queue.call(c,name,params);
   if(Array.isArray(c.sendQ)&&c.sendQ.length){
    const marker=c.sendQ.at(-1);
    if(typeof c.onTick==='function'&&Array.isArray(c.sendIds)&&
       c.sendIds.at(-1)===name&&c.sendQ.length===count+1){
     // Drain the existing batch in order. Do not jump a menu click or a
     // dimension acknowledgement, even under sustained inbound traffic.
     observed=handoff(c,()=>c.onTick());
     if(c.sendQ.includes(marker))throw Error('Batch did not drain.');
     s.watchedPacket=null;
    }else if(!c.sendQ.includes(s.watchedPacket)){
     s.watchedPacket=marker;s.queuedAt=m.now();
    }
   }
  }
 }catch{
  m.drop(s,'Bedrock outgoing transport failed. Reconnecting this profile. Check previous actions before resending.');
  throw Error('Bedrock send failed. Reconnecting this profile. Delivery unknown.');
 }
 if(m.sessions.get(s.id)!==s||s.status!=='ONLINE'||c._closed)throw Error('Connection closed while sending.');
 return {direct,observed};
}
module.exports={submit};
