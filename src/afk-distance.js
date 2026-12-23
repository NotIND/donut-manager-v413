'use strict';
// No rendering, texture loads or coordinate publication while AFK. A loaded
// column does not establish the simulation distance or prove a farm is ticking.
function measure(s,limit){
 const bed=s.edition==='bedrock',world=bed?s.worldView:s.client?.world;
 const point=bed?world?.p:s.client?.entity?.position;
 if(typeof world?.getColumn!=='function'||!point||![point.x,point.y,point.z].every(Number.isFinite))return null;
 const x=Math.floor(point.x/16),z=Math.floor(point.z/16),y=Math.floor((point.y-(bed?1.62:0))/16);
 let extent=0,columns=0,ready=0;
 for(let i=-limit;i<=limit;i++)for(let j=-limit;j<=limit;j++){
  const col=world.getColumn(x+i,z+j);
  if(!col)continue;
  columns++;
  if(bed&&!col.parts.has(y)&&(col.partial||col.clipped?.has(y)||col.polling&&y<=col.maxY))continue;
  ready++;
  extent=Math.max(extent,Math.abs(i),Math.abs(j));
 }
 return {columns,ready,extent};
}
function check(m,s){
 if(!s.savedRadius||s.status!=='ONLINE')return;
 const now=m.now(),bed=s.edition==='bedrock',client=s.client;
 const wanted=bed?s.repair.radius:Math.max(s.savedRadius,s.viewerDistance||0);
 if(!bed&&client._client?.state&&client._client.state!=='play')return;
 if(now>=(s.sampleAt??0)){
  s.sampleAt=now+15000;
  try{s.afkArea=measure(s,wanted);}catch{s.afkArea=null;}
 }
 if(bed&&s.savedRadius===32&&wanted===32&&now-s.since>=15000&&!s.home?.recentBlock()&&!s.home?.stat?.maintenancePending)
  s.worldView?.afk?.(Math.min(32,s.serverView||32));
 const local=bed?client.viewDistance:client.settings?.viewDistance;
 const drift=s.wireView!==wanted||Number.isInteger(local)&&local!==wanted;
 const silent=s.savedRadius===32&&wanted===32&&s.afkArea?.columns===0&&s.serverView==null&&now-s.since>=45000&&!s.emptyRadiusRetry;
 if(!drift&&!silent||now<(s.radiusRetryAt??s.since+15000))return;
 // Reapply a dropped local setting. A smaller reported server cap by
 // itself never causes any resend or reconnect.
 s.radiusRetryAt=now+60000;
 if(silent)s.emptyRadiusRetry=true;
 try{
  if(bed)s.repair.setRadius(s.savedRadius);
  else client.setSettings({viewDistance:wanted});
 }catch{m.log(s.id,'Could not reapply the saved terrain request. Will recheck.','warning');}
}
module.exports={measure,check};
