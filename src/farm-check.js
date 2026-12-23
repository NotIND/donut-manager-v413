'use strict';
// Per-run destination hints. Coordinates remain in the live worker. The
// stable landing or user mark is a profile/command-bound digest in the private journal.
const {createHash}=require('node:crypto');
const marks=new WeakMap(),lastHomes=new WeakMap();
function digest(...args){return createHash('sha256').update(JSON.stringify(args)).digest('hex');}
function binding(id,command){return digest(id,command);}
function get(stat){return marks.get(stat)?.record;}
function restore(stat,id,command,r){
 forget(stat);
 if(r&&r.key===binding(id,command)&&typeof r.spot==='string'&&/^[0-9a-f]{64}$/.test(r.spot))
  marks.set(stat,{record:{key:r.key,spot:r.spot,learned:r.learned===true}});
}
function forget(stat){lastHomes.delete(stat);marks.delete(stat);}
function cell(p){return [Math.round(p.x),Math.round(p.y),Math.round(p.z)];}
function mark(home,command,point,learned=false){
 const key=binding(home.s.id,command);
 lastHomes.delete(home.stat);
 marks.set(home.stat,{record:{key,learned,spot:digest(key,home.dimension(),...cell(point))}});
}
function matches(home,point){
 const mark=marks.get(home.stat);
 if(!mark||!point)return false;
 const dim=home.dimension(),[x,y,z]=cell(point),cellKey=[dim,x,y,z].join('/');
 if(mark.cellKey===cellKey)return mark.matches;
 mark.cellKey=cellKey;
 const {key,spot}=mark.record;
 for(let i=-2;i<=2;i++)for(let j=-2;j<=2;j++)for(let k=-2;k<=2;k++){
  if(i*i+j*j+k*k<=4&&digest(key,dim,x+i,y+j,z+k)===spot)return mark.matches=true;
 }
 return mark.matches=false;
}
function marked(stat){return !!get(stat)&&!get(stat).learned;}
function unlearn(stat){
 lastHomes.delete(stat);
 if(get(stat)?.learned)marks.delete(stat);
}
module.exports={lastHomes,get,restore,forget,mark,matches,marked,unlearn};
