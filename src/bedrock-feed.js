'use strict';
// Recognize complete, short server death notices only. Do not classify player
// chat as system feedback. Keep unknown messages and this bot's own deaths.
const {classify}=require('./maintenance');
const death=/^([.a-z0-9_#-]{1,32}) (?:drowned|withered away|died|burned to death|went up in flames|fell from a high place|fell out of the world|tried to swim in lava|hit the ground too hard|starved to death|suffocated in a wall|was blown up by [\w.# -]{1,40}|was (?:slain|shot|killed) by [\w.# -]{1,48})(?: whilst fighting [\w.# -]{1,32})?[.!]?$/i;
const deathKey=/^%?death\.(?:attack|fell)\.[a-z0-9_.]+$/i;
const strip=value=>String(value??'').replace(/§[0-9a-u]/gi,'').trim();
function otherDeath(p,text,c){
 if(text.length>140||/\b(?:teleport|permission|cooldown|command|settings)\b/i.test(text))return false;
 const victim=deathKey.test(text)?strip(p.parameters?.[0]):death.exec(text)?.[1];
 if(!victim)return false;
 const normalize=n=>String(n).replace(/^\./,'').replace(/ /g,'_').toLowerCase();
 const own=[c.profile?.name,c.username].filter(Boolean);
 return own.length>0&&own.every(n=>normalize(n)!==normalize(victim));
}

function receive(m,s,p){
 if(typeof p?.message!=='string')return;
 const system=!p.source_name&&!['chat','whisper','announcement','whisper_json',1,7,8,10].includes(p.type);
 const body=strip(p.message.slice(0,4096));
 if(system&&otherDeath(p,body,s.client)){
  s.hiddenDeaths=(s.hiddenDeaths||0)+1;
  return;
 }
 const args=Array.isArray(p.parameters)?p.parameters.slice(0,32).map(x=>strip(String(x).slice(0,512))):[];
 const message=[body,...args].join(' ').slice(0,4096);
 if(system){
  const signal=classify(message);
  s.home.message(message,signal);
  s.commands.feedback(message,signal);
 }
 m.chat(s.id,'incoming',(p.source_name?strip(p.source_name)+': ':'')+message);
}
module.exports={receive};
