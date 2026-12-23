'use strict';
const {registry,ASSET_VERSION,AIR,UNKNOWN}=require('./bedrock-palette');
const {sample,viewRange,coverage:countColumns}=require('./world-view');
const pos=p=>p&&[p.x,p.y,p.z].every(x=>Number.isFinite(x)&&Math.abs(x)<33554432);
const dim=x=>({overworld:0,nether:1,end:2,the_end:2}[x]??Number(x));
const key=(x,z)=>x+','+z;
const slot=(x,y,z)=>((x&15)<<8)|((z&15)<<4)|(y&15);
const rad=Math.PI/180;
function zigzag(r){
 let v=0;
 for(let shift=0;shift<=28;shift+=7){
  const b=r.buf.readUInt8(r.i++);
  if(shift===28&&b>15)throw Error('Invalid block ID.');
  v|=(b&127)<<shift;
  if(b<128)return (v>>>1)^-(v&1);
 }
 throw Error('Invalid block ID.');
}
// Network palettes pack X,Z,Y in 32-bit words, with unused high bits per word.
// Keep packed storage so an idle bot never allocates per-block objects.
function layer(r){
 const header=r.buf.readUInt8(r.i++),bits=header>>>1;
 if(!(header&1)||![0,1,2,3,4,5,6,8,16].includes(bits))throw Error('Unsupported block palette.');
 const per=bits?Math.floor(32/bits):0,bytes=bits?Math.ceil(4096/per)*4:0;
 if(r.i+bytes>r.buf.length)throw Error('Truncated section.');
 const words=bytes?Buffer.from(r.buf.subarray(r.i,r.i+bytes)):null;
 r.i+=bytes;
 const count=bits?zigzag(r):1;
 if(count<1||count>Math.min(4096,2**bits))throw Error('Invalid block palette size.');
 const ids=new Uint32Array(count);
 for(let i=0;i<count;i++)ids[i]=zigzag(r)>>>0;
 return {ids,words,per,bits,mask:(1<<bits)-1};
}
function section(r,y){
 const v=r.buf.readUInt8(r.i++);
 if(![1,8,9].includes(v))throw Error('Unsupported subchunk.');
 const count=v===1?1:r.buf.readUInt8(r.i++);
 if(count>2)throw Error('Invalid storage count.');
 if(v===9)y=r.buf.readInt8(r.i++);
 return {y,base:count?layer(r):null,liquid:count===2?layer(r):null};
}
function idAt(storage,i){
 if(!storage)return null;
 if(storage.changes?.has(i))return storage.changes.get(i);
 const {words,per,bits,mask,ids}=storage;
 if(!ids)return null;
 return ids[words?(words.readUInt32LE(Math.floor(i/per)*4)>>>((i%per)*bits))&mask:0];
}
function subRequest(version,dimension,origin,offsets){
 const modern=Number(version.split('.')[1])>=26&&Number(version.split('.')[2])>=40;
 // Some earlier protocol data also names these keys x, y, z. The serializer
 // only writes its declared fields. Both shapes carry exactly the same offsets.
 const requests=offsets.map(([x,y,z])=>modern?{x,y,z}:{dx:x,dy:y,dz:z,x,y,z});
 return {dimension,origin,requests};
}
class BedrockWorld{
 constructor(client,version,current=()=>true,lookup=registry,guard=null){
  this.guard=guard;this.nextRequest=0;this.staged=new Map();this.stagedBytes=0;
  this.c=client;this.version=version;this.current=current;this.lookup=lookup;
  this.outer=new Map();this.outerBytes=0;this.distant=new Map();this.distantBytes=0;
  this.columns=new Map();this.actors=new Map();this.listeners=[];this.yaw=0;this.pitch=0;this.dimension=0;
  this.revision=0;this.malformed=0;this.online=false;
  const on=(name,fn)=>{
   const listener=p=>{if(this.closed||!current())return;try{fn(p||{});}catch{this.malformed++;}};
   this.listeners.push([name,listener]);client.on(name,listener);
  };
  on('start_game',p=>{
   if(this.id!=null||dim(p.dimension)!==this.dimension)this.reset(p.dimension);this.id=String(p.runtime_entity_id??client.entityId);
   this.hashed=!!p.block_network_ids_are_hashes;this.resolve=null;
   this.move(p.player_position,p.rotation?.z??p.rotation?.y,p.rotation?.x);
  });
  // AFK profiles only retain the nearby terrain sent by the server. Resolving
  // the registry and requesting optional sections are viewer-only operations.
  on('spawn',()=>{this.online=true;});
  on('change_dimension',p=>{this.reset(p.dimension);this.move(p.position);});
  on('respawn',p=>{if(p.runtime_entity_id==null||this.own(p.runtime_entity_id))this.move(p.position);});
  on('move_player',p=>{if(this.own(p.runtime_id))this.move(p.position,p.yaw,p.pitch);else this.actor(p);});
  on('correct_player_move_prediction',p=>{if(p.prediction_type!=='vehicle')this.move(p.position);});
  // The publisher announces where chunks are being sent, sometimes long
  // before MovePlayer arrives. It never changes the bot or camera position.
  on('network_chunk_publisher_update',p=>{
   const q=p.coordinates??p.position;
   if(pos(q))this.publisher={x:q.x>>4,z:q.z>>4,time:Date.now()};
  });
  on('level_chunk',p=>this.column(p));
  on('subchunk',p=>this.subchunks(p));
  for(const event of ['update_block','update_block_synced'])on(event,p=>this.update(p,p.layer));
  on('update_subchunk_blocks',p=>{
   for(const [j,list] of [p.blocks,p.extra].entries())if(Array.isArray(list))for(const b of list.slice(0,4096))this.update(b,j);
  });
  on('add_entity',p=>this.actor(p,p.entity_type||p.type||'entity'));
  on('add_player',p=>this.actor(p,'player'));
  on('move_entity',p=>this.actor(p));
  on('remove_entity',p=>{for(const [id,a] of this.actors)if(a.unique===String(p.entity_id_self??p.entity_id))this.actors.delete(id);});
  on('close',()=>this.dispose());
 }
 own(id){return id!=null&&String(id)===this.id;}
 actor(p,type){
  const id=p.runtime_entity_id??p.runtime_id;if(id==null||this.own(id)||!pos(p.position))return;
  const old=this.actors.get(String(id));
  if(!old&&!type)return;
  if(!old&&this.actors.size>=192)this.actors.delete(this.actors.keys().next().value);
  this.actors.set(String(id),{name:old?.name||String(type).replace(/^minecraft:/,'').slice(0,50),position:p.position,
   unique:old?.unique??String(p.entity_id_self??p.entity_id??id),yaw:(p.yaw||0)*rad});
 }
 reset(d){
  this.publisher=this.anchor=null;this.nextRequest=0;this.staged.clear();this.stagedBytes=0;this.dimension=Number.isInteger(dim(d))?dim(d):0;this.columns.clear();this.outer.clear();this.outerBytes=0;this.distant.clear();this.distantBytes=0;this.actors.clear();this.p=null;
  this.revision++;this.hasPolling=false;this.demand=null;clearTimeout(this.timer);this.timer=null;
 }
 dispose(){
  if(this.closed)return;this.closed=true;this.reset(0);
  for(const [n,f] of this.listeners)this.c.removeListener(n,f);
  this.listeners.length=0;this.resolve=null;
 }
 near(x,z){return this.p&&Number.isInteger(x)&&Number.isInteger(z)&&Math.abs(x-this.cx)<=3&&Math.abs(z-this.cz)<=3;}
 get keepRadius(){return Math.max(16,Math.min(32,this.guard?.radius||16));}
 inRange(x,z){return this.p&&Number.isInteger(x)&&Number.isInteger(z)&&Math.abs(x-this.cx)<=this.keepRadius&&Math.abs(z-this.cz)<=this.keepRadius;}
 isOuter(x,z){return Math.max(Math.abs(x-this.cx),Math.abs(z-this.cz))>16;}
 getColumn(x,z){const k=key(x,z);return this.columns.get(k)||this.distant.get(k)||this.outer.get(k);}
 removeFar(k){
  if(this.outer.has(k)){this.outerBytes-=this.outer.get(k).bytes;this.outer.delete(k);}
  const prev=this.distant.get(k);
  if(prev){this.distantBytes-=prev.bytes||0;this.distant.delete(k);}
 }
 storeColumn(col){
  const k=key(col.x,col.z);
  this.removeFar(k);
  if(this.near(col.x,col.z)){this.columns.set(k,col);return;}
  this.columns.delete(k);
  if(!this.inRange(col.x,col.z))return;
  // Retain only a vertical band for distant terrain. Track the packed data
  // and cap its size even for unusually large or change-heavy columns.
  const outer=this.isOuter(col.x,col.z);
  const center=outer?Math.floor((this.p.y-1.62)/16):this.cy,band=outer?1:3;
  let bytes=256;
  for(const [y,s] of col.parts){
   if(y<center-band||y>center+band){
    // IDs in a discarded band have no known replacement.
    (col.clipped??=new Set()).add(y);col.parts.delete(y);col.requested.delete(y);continue;
   }
   bytes+=96;
   for(const layer of [s.base,s.liquid])if(layer)
    bytes+=80+(layer.words?.byteLength||0)+(layer.ids?.byteLength||0)+(layer.changes?.size||0)*48;
  }
  col.bytes=bytes;
  if(outer){
   this.outer.set(k,col);this.outerBytes+=bytes;
   while(this.outerBytes>24*1024*1024)this.removeFar(this.outer.keys().next().value);
   return;
  }
  this.distantBytes+=bytes;this.distant.set(k,col);
  while(this.distantBytes>16*1024*1024)this.removeFar(this.distant.keys().next().value);
 }
 move(p,yaw,pitch){
  if(!pos(p))return;
  if(Number.isFinite(yaw))this.yaw=yaw;
  if(Number.isFinite(pitch))this.pitch=pitch;
  const oldX=this.cx,oldZ=this.cz,oldY=this.cy;
  this.p=p;this.cx=Math.floor(p.x/16);this.cy=Math.floor(p.y/16);this.cz=Math.floor(p.z/16);
  if(oldX!==this.cx||oldZ!==this.cz||oldY!==this.cy){
   for(const [k,c] of [...this.distant,...this.outer]){
    if(!this.inRange(c.x,c.z))this.removeFar(k);
    else if(this.near(c.x,c.z)||this.outer.has(k)!==this.isOuter(c.x,c.z))this.storeColumn(c);
   }
   for(const c of this.columns.values())if(!this.near(c.x,c.z))this.storeColumn(c);
   // A destination can arrive before the matching move/teleport packet.
   const now=Date.now();
   for(const [k,v] of [...this.staged]){
    const stale=now-v.time>30000;
    if(!stale&&!this.inRange(v.p.x,v.p.z))continue;
    this.stagedBytes-=v.size;this.staged.delete(k);
    if(!stale)try{this.column(v.p);}catch{this.malformed++;}
   }
  }
  this.revision++;
 }
 get bottom(){return this.dimension===0?-4:0;}
 get top(){return this.dimension===0?19:this.dimension===1?7:15;}
 stage(p){
  if(!Number.isInteger(p.x)||!Number.isInteger(p.z))return;
  const now=Date.now(),size=128+(p.payload?.length||0);
  if(size>2097152)return;
  const center=this.publisher&&now-this.publisher.time<30000?this.publisher:null;
  if(!this.anchor||now-this.anchor.time>10000)this.anchor={x:p.x,z:p.z,time:now};
  const focus=center||this.anchor;
  const dist=(q,o)=>Math.max(Math.abs(q.x-o.x),Math.abs(q.z-o.z));
  // A normal 32-chunk stream can send thousands of outer columns. Reserve
  // space for the destination rather than keeping just the last packets.
  if(center&&dist(p,center)>this.keepRadius&&this.p&&dist(center,{x:this.cx,z:this.cz})>3)return;
  const k=key(p.x,p.z);
  if(this.staged.has(k)){this.stagedBytes-=this.staged.get(k).size;this.staged.delete(k);}
  const announced=center&&(!this.p||dist(center,{x:this.cx,z:this.cz})>3);
  const cap=announced?(2*this.keepRadius+1)**2:64,bytes=announced?8388608:2097152;
  const rank=q=>announced?dist(q,focus):Math.min(4,dist(q,this.anchor));
  while(this.staged.size>=cap||this.stagedBytes+size>bytes){
   let worst=-1,victim;
   for(const [key,v] of this.staged){
    const score=now-v.time>30000?Infinity:rank(v.p);
    if(score>worst){worst=score;victim=key;}
    if(score>=rank(p)&&score>= (announced?this.keepRadius:4))break;
   }
   if(!victim||worst<rank(p))return;
   this.stagedBytes-=this.staged.get(victim).size;this.staged.delete(victim);
  }
  this.staged.set(k,{time:now,size,p:{x:p.x,z:p.z,sub_chunk_count:p.sub_chunk_count,highest_subchunk_count:p.highest_subchunk_count,payload:p.payload?Buffer.from(p.payload):null}});
  this.stagedBytes+=size;
 }
 column(p){
  if(p.dimension!=null&&dim(p.dimension)!==this.dimension||p.cache_enabled)return;
  if(!this.inRange(p.x,p.z))return this.stage(p);
  // Do not let an older buffered copy overwrite a fresh column on a later move.
  const k=key(p.x,p.z),early=this.staged.get(k);
  if(early){this.stagedBytes-=early.size;this.staged.delete(k);}
  const count=p.sub_chunk_count;
  if(!Number.isInteger(count))return;
  // Zero is also the ordinary empty-column encoding. Older protocols
  // use negative sentinels. Newer ones carry an explicit optional limit.
  const sentinel=[-2,-1,4294967294,4294967295].includes(count);
  const limit=p.highest_subchunk_count;
  const polling=sentinel||(Number.isInteger(limit)&&limit>=-1);
  const prior=this.getColumn(p.x,p.z);
  const col={x:p.x,z:p.z,parts:new Map(),polling,requested:new Set(),attempts:new Map(),
   maxY:Number.isInteger(limit)&&limit>=0?Math.min(this.top,this.bottom+limit):this.top};
  if(polling&&prior?.polling){
   // Repeated advertisements are common. Keep received sections and in-flight
   // requests together, discarding sections beyond a new lower height limit.
   for(const [y,part] of prior.parts)if(y<=col.maxY)col.parts.set(y,part);
   for(const y of prior.requested)if(y<=col.maxY){col.requested.add(y);col.attempts.set(y,prior.attempts.get(y));}
  }
  if(count>0&&count<=64){
   if(!Buffer.isBuffer(p.payload)||p.payload.length>2097152)return;
   const r={buf:p.payload,i:0};
   for(let i=0;i<count;i++){
    let s;
    try{s=section(r,this.bottom+i);}
    catch(err){
     // A bad trailing section must not erase a valid prefix. Never
     // substitute air for the truncated remainder or discard a good copy.
     if(!i||prior)throw err;
     this.malformed++;col.partial=true;break;
    }
    col.parts.set(s.y,s);
    col.requested.delete(s.y);col.attempts.delete(s.y);
   }
  }else if(!polling&&count!==0)return;
  const pub=this.publisher;
  if(!this.near(p.x,p.z)&&pub&&Date.now()-pub.time<30000&&
     Math.abs(pub.x-p.x)<=3&&Math.abs(pub.z-p.z)<=3)this.stage(p);
  this.storeColumn(col);this.revision++;
  if(polling)this.hasPolling=true;
  if(polling&&this.demand)this.plan();
 }
 // Viewer reads and the AFK health clock share a single bounded queue.
 // Only explicitly advertised request-mode columns are eligible.
 afk(chunks){
  if(!this.online||this.closed||this.guard?.passive||this.noRequests||!this.p)return;
  const now=Date.now();
  if(this.demand?.until>now&&!this.demand.afk)return;
  if(!this.hasPolling)return;
  this.bursts=0;
  this.demand={afk:true,radius:chunks*16,until:now+4800};
  this.plan();
 }
 wantTerrain(radius){
  if(!this.online||this.closed||this.guard?.passive||this.noRequests)return;

  this.bursts=0;this.demand={radius:Math.min(viewRange(radius),(this.guard?.radius||16)*16),until:Date.now()+1600};
  this.plan();
 }
 plan(){
  if(this.timer||!this.demand||this.closed||this.noRequests||this.guard?.passive)return;
  const now=Date.now();
  if(this.demand.until<=now)return;
  this.timer=setTimeout(()=>{
   this.timer=null;
   try{this.request();}catch{
    this.noRequests=true;this.malformed++;
    this.guard?.pauseViewer('the optional terrain request failed');
   }
  },Math.max(0,this.nextRequest-now));
  this.timer.unref?.();
 }
 request(){
  const now=Date.now();
  if(!this.demand||this.demand.until<=now||now<this.nextRequest||this.noRequests||this.guard?.passive||
     !this.online||this.closed||!this.current()||this.c._closed||!this.p)return;
  const pending=[],r=this.demand.radius,fy=Math.floor(this.p.y-1.62);
  for(const c of [...this.columns.values(),...this.distant.values(),...this.outer.values()]){
   const dx=c.x-this.cx,dz=c.z-this.cz;
   if(!c.polling||c.x<Math.floor((this.p.x-r)/16)||c.x>Math.floor((this.p.x+r)/16)||
      c.z<Math.floor((this.p.z-r)/16)||c.z>Math.floor((this.p.z+r)/16))continue;
   const outer=this.isOuter(c.x,c.z),wide=r>32&&!this.demand.afk;
   const low=outer?(fy>>4)-1:(fy-(wide?32:12))>>4;
   const high=outer?(fy>>4)+1:(fy+(wide?47:19))>>4;
   for(let y=Math.max(this.bottom,low);y<=Math.min(c.maxY,high);y++){
    if(c.parts.has(y))continue;
    const tried=c.attempts.get(y);
    if(tried&&(tried.count>=3||now<tried.after))continue;
    pending.push({c,y,offset:[dx,y-this.cy,dz],priority:(y<((fy-12)>>4)||y>((fy+19)>>4)?20:0)+Math.max(Math.abs(dx),Math.abs(dz))+Math.abs(y-this.cy)*.5+(tried?.count||0)*.2});
   }
  }
  if(!pending.length)return;
  const batch=pending.sort((a,b)=>a.priority-b.priority).slice(0,12);
  const packet=subRequest(this.version,this.dimension,{x:this.cx,y:this.cy,z:this.cz},batch.map(b=>b.offset));
  if(this.c.serializer?.createPacketBuffer){
   const bytes=this.c.serializer.createPacketBuffer({name:'subchunk_request',params:packet});
   if(!Buffer.isBuffer(bytes)||!bytes.length)throw Error('Cannot encode terrain request.');
  }
  this.nextRequest=now+(this.demand.afk?500:160);
  for(const {c,y} of batch){
   c.requested.add(y);
   const count=1+(c.attempts.get(y)?.count||0);
   c.attempts.set(y,{count,after:now+(count===1?3000:9000)});
  }
  this.guard?.viewerRequest(batch.length);
  this.c.queue('subchunk_request',packet);
  // Wait for a response after a small burst. A single missed batch used to
  // delay all other visible columns until the next HTTP poll.
  if(pending.length>batch.length&&++this.bursts<4)this.plan();
 }
 subchunks(p){
  if(!pos(p.origin)||dim(p.dimension)!==this.dimension||!Array.isArray(p.entries))return;
  for(const entry of p.entries.slice(0,256)){
   const delta=entry.offset??entry;
   const x=p.origin.x+(delta.dx??delta.x),z=p.origin.z+(delta.dz??delta.z),y=p.origin.y+(delta.dy??delta.y);
   const col=this.getColumn(x,z);
   if(!col||!Number.isInteger(y)||y<this.bottom||y>this.top)continue;
   if(entry.result===6||entry.result==='success_all_air')col.parts.set(y,{y});
   else if((entry.result===1||entry.result==='success')&&Buffer.isBuffer(entry.payload)&&entry.payload.length<=262144){
    try{const s=section({buf:entry.payload,i:0},y);if(s.y!==y)throw Error();col.parts.set(y,s);}catch{this.malformed++;continue;}
   }else continue;
   if(!this.near(x,z))this.storeColumn(col);
   this.revision++;
   if(col.polling&&col.requested.delete(y)){this.bursts=0;col.attempts.delete(y);this.plan();}
  }
 }
 update(p,j=0){
  const q=p.position,id=p.block_runtime_id??p.runtime_id;
  if(!pos(q)||!Number.isInteger(id)||![0,1].includes(j))return;
  const col=this.getColumn(q.x>>4,q.z>>4),y=q.y>>4;
  if(!col||y<this.bottom||y>this.top)return;
  let s=col.parts.get(y);
  if(!s){if(col.polling)return;s={y};col.parts.set(y,s);}
  const l=s[j?'liquid':'base']??={};
  (l.changes??=new Map()).set(slot(q.x,q.y,q.z),id>>>0);if(!this.near(col.x,col.z))this.storeColumn(col);this.revision++;
 }
 snapshot(time,radius){
  if(!this.p)throw Error('Waiting for Bedrock spawn position…');
  if(!this.columns.size&&!(radius>32&&(this.distant.size||this.outer.size)))throw Error('Waiting for nearby Bedrock chunks…');
  try{this.resolve??=this.lookup(this.version,this.hashed);}catch{throw Error('Bedrock block data missing. Check the installed minecraft-data version.');}
  this.wantTerrain(radius);
  const resolve=this.resolve,point={x:this.p.x,y:this.p.y-1.62,z:this.p.z};
  let cx,cz,cy,col,s;
  const read=(x,y,z)=>{
   const X=x>>4,Y=y>>4,Z=z>>4;
   if(X!==cx||Z!==cz){cx=X;cz=Z;col=this.getColumn(X,Z);cy=null;}
   if(!col)return UNKNOWN;
   if(cy!==Y){cy=Y;s=col.parts.get(Y);}
   if(!s&&col.clipped?.has(Y))return UNKNOWN;
   if(!s)return (col.partial||col.polling)&&Y>=this.bottom&&Y<=col.maxY?UNKNOWN:AIR;
   const i=slot(x,y,z),id=idAt(s.base,i);
   const b=id===null?AIR:id===undefined?UNKNOWN:resolve(id);
   if(b.name!=='air'||!s.liquid)return b;
   const water=idAt(s.liquid,i);
   return water==null?AIR:resolve(water);
  };
  const frame=sample(point,Math.PI-this.yaw*rad,-this.pitch*rad,1.62,read,this.actors.values(),time,radius,this.bottom*16);
  frame.coverage=countColumns(point,viewRange(radius),(x,z)=>this.getColumn(x,z));
  let missing=0;
  const coverage=frame.coverage;
  for(const c of [...this.columns.values(),...this.distant.values(),...this.outer.values()]){
   if(c.polling&&Math.abs(c.x-this.cx)<=coverage.radius&&Math.abs(c.z-this.cz)<=coverage.radius)
    for(let y=Math.max(this.bottom,(Math.floor(point.y)-12)>>4);y<=Math.min(c.maxY,(Math.floor(point.y)+19)>>4);y++)if(!c.parts.has(y))missing++;
  }
  return {...frame,missingSections:missing,version:ASSET_VERSION,edition:'bedrock',protocol:this.version,passiveView:!!(this.guard?.passive||this.noRequests),decodeWarnings:this.malformed,retainedColumns:this.columns.size+this.distant.size+this.outer.size};
 }
}
module.exports={BedrockWorld,section,idAt,subRequest,slot};
