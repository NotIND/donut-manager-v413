'use strict';
// Shared read-only Java and Bedrock renderer using locally cached vanilla resources.
// No movement/interaction API. All world data is already present on the bot.
const VanillaView=(()=>{
const FACES={down:{n:[0,-1,0],v:[[0,0,1],[1,0,1],[1,0,0],[0,0,0]],shade:.57},up:{n:[0,1,0],v:[[0,1,0],[1,1,0],[1,1,1],[0,1,1]],shade:1},north:{n:[0,0,-1],v:[[1,1,0],[0,1,0],[0,0,0],[1,0,0]],shade:.8},south:{n:[0,0,1],v:[[0,1,1],[1,1,1],[1,0,1],[0,0,1]],shade:.8},west:{n:[-1,0,0],v:[[0,1,0],[0,1,1],[0,0,1],[0,0,0]],shade:.69},east:{n:[1,0,0],v:[[1,1,1],[1,1,0],[1,0,0],[1,0,1]],shade:.69}};
const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));const strip=s=>typeof s==='string'?s.replace(/^minecraft:/,''):'';
function modelPath(s){s=strip(s);return /^block\/[a-z0-9_/-]+$/.test(s)?'models/'+s+'.json':null;}
function texturePath(s){s=strip(s);return /^(?:block|entity)\/[a-z0-9_/-]+$/.test(s)?'textures/'+s+'.png':null;}
function condition(rule,props){if(!rule)return true;if(Array.isArray(rule))return rule.every(x=>condition(x,props));return Object.entries(rule).every(([k,v])=>k==='OR'?v.some(x=>condition(x,props)):k==='AND'?v.every(x=>condition(x,props)):String(v).split('|').includes(String(props[k])));}
function choose(state,props){const result=[];if(state?.variants){const entries=Object.entries(state.variants);const matched=entries.filter(([k])=>k.split(',').filter(Boolean).every(pair=>{const [p,v]=pair.split('=');return String(props[p])===v;})).sort((a,b)=>b[0].length-a[0].length);if(matched.length)result.push(matched[0][1]);else if(entries.length)result.push(entries[0][1]);}for(const part of state?.multipart||[])if(condition(part.when,props))result.push(part.apply);return result.map(x=>Array.isArray(x)?x[0]:x).filter(x=>x?.model);}
function resolveTexture(value,textures){let v=value;for(let i=0;i<12&&typeof v==='string'&&v.startsWith('#');i++)v=textures[v.slice(1)];return texturePath(v);}
function rotation(p,origin,axis,degrees,rescale=false){const a=degrees*Math.PI/180,c=Math.cos(a),s=Math.sin(a),q=p.map((v,i)=>v-origin[i]);const i=axis==='x'?1:axis==='y'?2:0,j=axis==='x'?2:axis==='y'?0:1;const k=rescale?1/Math.max(.5,Math.abs(c)):1;[q[i],q[j]]=[(q[i]*c-q[j]*s)*k,(q[i]*s+q[j]*c)*k];return q.map((v,i)=>v+origin[i]);}
function defaultUV(face,f,t){switch(face){case 'down':return [f[0],16-t[2],t[0],16-f[2]];case 'up':return [f[0],f[2],t[0],t[2]];case 'north':return [16-t[0],16-t[1],16-f[0],16-f[1]];case 'south':return [f[0],16-t[1],t[0],16-f[1]];case 'west':return [f[2],16-t[1],t[2],16-f[1]];default:return [16-t[2],16-t[1],16-f[2],16-f[1]];}}
function cube(tex){return {elements:[{from:[0,0,0],to:[16,16,16],faces:Object.fromEntries(Object.keys(FACES).map(k=>[k,{texture:tex,cullface:k}]))}],textures:{}};}
const mobs={zombie:'zombie/zombie',husk:'zombie/husk',drowned:'zombie/drowned',skeleton:'skeleton/skeleton',stray:'skeleton/stray',wither_skeleton:'skeleton/wither_skeleton',creeper:'creeper'};
function entityPath(name){return Object.hasOwn(mobs,name)?'textures/entity/'+mobs[name]+'.png':null;}
// Block entities use a separate texture sheet in the vanilla client. Crop a
// representative face rather than displaying the entire UV layout on each side.
function special(name){
 const chest={chest:'normal',trapped_chest:'trapped',ender_chest:'ender'};
 if(Object.hasOwn(chest,name))return 'entity/chest/'+chest[name];
 if(name==='shulker_box'||name.endsWith('_shulker_box'))return 'entity/shulker/shulker'+(name==='shulker_box'?'':'_'+name.slice(0,-12));
 if(name.endsWith('_bed'))return 'entity/bed/'+name.slice(0,-4);
 if(name==='water'||name==='lava')return 'block/'+name+'_still';
 if(name==='item_frame'||name==='glow_item_frame')return 'block/item_frame';
 if(name==='moving_piston'||name==='piston_head')return 'block/piston_top';
 if(name==='decorated_pot')return 'entity/decorated_pot/decorated_pot_side';
 if(name==='conduit')return 'entity/conduit/base';
 if(name==='bell')return 'entity/bell/bell_body';
 if(name==='trident')return 'entity/trident';
 if(name==='bubble_column')return 'block/water_still';
 if(name==='end_portal'||name==='end_gateway')return 'block/obsidian';
 if(name.endsWith('_banner'))return 'block/'+name.replace(/(_wall)?_banner$/,'_wool');
 if(name.endsWith('_sign'))return 'block/'+name.replace(/(_wall)?(_hanging)?_sign$/,'_planks');
 return 'block/'+name;
}
async function modelsFor(loader,name,props){
 let particle;
 const models=[],state=await loader.json('blockstates/'+name+'.json');
 for(const choice of choose(state,props)){
  const m=await loader.model(choice.model);
  if(m.elements?.length)models.push({m,choice});
  else particle??=resolveTexture(m.textures?.particle,m.textures||{});
 }
 if(!models.length){
  const src=special(name);
  // Prefer an entity sheet when one exists. Particle textures are often
  // the only actual surface supplied by a built-in renderer model.
  const tex=particle&&src==='block/'+name?particle.slice(9,-4):src;
  models.push({m:cube(tex),choice:{}});
 }
 return models;
}
// A visibly labelled, generated preview when the host has yet to download a
// texture. No external image requests are made by this path.
function preview(ctx,t,name){
 let seed=37;
 for(const c of name)seed=(Math.imul(seed,31)+c.charCodeAt(0))>>>0;
 const rand=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)>>>16)/65536;
 const colors=[[/water|lapis/,[44,106,202]],[/lava|fire|magma/,[232,98,26]],[/grass|leaves|vine|bamboo|cactus|sugar_cane|kelp|moss|crop|wheat|fern/,[93,151,64]],[/chest|barrel/,[176,114,52]],[/dirt|mud|farmland|soul/,[128,89,61]],[/log|wood|plank|fence|door|oak|spruce/,[157,121,78]],[/snow|quartz|birch|white|iron/,[214,219,217]],[/sand|end_stone/,[212,202,155]],[/glass|ice|diamond|prismarine/,[130,203,213]],[/red|brick|nether/,[153,61,49]],[/deepslate|bedrock|black|obsidian|hopper/,[61,61,70]],[/gold|yellow|torch/,[240,190,55]],[/purpur|shulker|purple/,[146,94,167]]];
 const base=colors.find(([re])=>re.test(name))?.[1]||[130,130,131];
 for(let y=0;y<16;y++)for(let x=0;x<16;x++){
  if(/glass/.test(name)&&x&&x<15&&y&&y<15&&x+y!==10)continue;
  let d=Math.round(rand()*34-17);
  if(/planks|chest/.test(name)&&y%4===0)d-=34;
  if(/brick/.test(name)&&(!((x+4*(y>>2))%8)||y%4===0))d+=34;
  ctx.fillStyle='rgb('+base.map(v=>clamp(v+d,0,255)).join(',')+')';
  ctx.fillRect(t.x+2*x,t.y+2*y,2,2);
 }
}
class Assets{
 constructor(version,signal){this.version=version;this.signal=signal;this.jsonCache=new Map();this.modelCache=new Map();this.textureCache=new Map();this.canvas=document.createElement('canvas');this.canvas.width=this.canvas.height=2048;this.ctx=this.canvas.getContext('2d');this.ctx.imageSmoothingEnabled=false;this.tiles=0;this.previewCount=0;this.missingPaths=new Set();this.broken=0;this.missing=this.solid([255,0,255],[30,20,30]);this.marker=this.solid([250,193,75],[130,85,25]);}
 tile(){if(this.tiles>=4096)return this.missing;const i=this.tiles++;return {x:i%64*32,y:Math.floor(i/64)*32};}
 solid(a,b){const t=this.tile();for(let y=0;y<4;y++)for(let x=0;x<4;x++){this.ctx.fillStyle='rgb('+((x+y)%2?a:b).join(',')+')';this.ctx.fillRect(t.x+x*8,t.y+y*8,8,8);}return t;}
 use(pack){this.pack=pack;this.previewCount??=0;}
 json(name){return this.pack?.json?.[name]||null;}
 model(name,chain=[]){const p=modelPath(name);if(!p||chain.includes(p)||chain.length>24)return Promise.resolve({});if(!this.modelCache.has(p))this.modelCache.set(p,(async()=>{const m=await this.json(p);if(!m)return {};const parent=m.parent?await this.model(m.parent,[...chain,p]):{};return {...parent,...m,textures:{...parent.textures,...m.textures},elements:m.elements??parent.elements};})().catch(e=>{this.modelCache.delete(p);throw e;}));return this.modelCache.get(p);}
 texture(name){
  if(!name)return Promise.resolve(this.missing);
  if(!this.textureCache.has(name))this.textureCache.set(name,(async()=>{
   const raw=this.pack?.png?.[name],t=this.tile();if(t===this.missing)return t;
   if(raw)try{
    const data=Uint8Array.from(atob(raw),c=>c.charCodeAt(0));
    const bitmap=await createImageBitmap(new Blob([data],{type:'image/png'}));
    try{
     const w=bitmap.width,h=bitmap.height;
     let rect=[0,0,w,name.includes('/block/')?Math.min(w,h):h];
     if(name.includes('/entity/chest/'))rect=[14,33,14,10];
     if(name.includes('/entity/shulker/'))rect=[16,0,16,16];
     if(name.includes('/entity/bed/'))rect=[6,6,16,16];
     this.ctx.drawImage(bitmap,...rect,t.x,t.y,32,32);t.sourceWidth=rect[2];t.sourceHeight=rect[3];
     return t;
    }finally{bitmap.close();}
   }catch{this.broken++;}
   this.missingPaths.add(name);preview(this.ctx,t,name);this.previewCount++;return t;
  })());
  return this.textureCache.get(name);
 }
 async entity(name){const path=entityPath(name);return path&&this.pack?.png?.[path]?this.texture(path):null;}
 async block(name,props){
  try{
   const faces=await this.modelFaces(name,props);
   if(faces.length>1536||faces.some(f=>!f.vertices.flat().every(Number.isFinite)||!Array.isArray(f.uv)||f.uv.length!==4||!f.uv.every(Number.isFinite)))throw Error();
   return faces;
  }catch{
   // Isolate a malformed block. Other blocks keep their normal resources.
   this.broken++;
   const tile=await this.texture(texturePath(special(name)));
   return Object.values(FACES).map(f=>({vertices:f.v,t:tile,uv:[0,0,16,16],tint:[1,1,1],shade:f.shade,cull:f.n}));
  }
 }
 async modelFaces(name,props){if(!/^[a-z0-9_]+$/.test(name))return [];if(['air','unknown','barrier','light','structure_void'].includes(name))return [];const models=await modelsFor(this,name,props);await Promise.all([...new Set(models.flatMap(({m})=>m.elements.slice(0,128).flatMap(e=>Object.values(e.faces||{}).map(f=>resolveTexture(f.texture,m.textures||{})))))].map(path=>this.texture(path)));const out=[];for(const {m,choice} of models){for(const e of m.elements.slice(0,128)){const from=e.from,to=e.to;if(!Array.isArray(from)||!Array.isArray(to)||from.length!==3||to.length!==3)continue;for(const [key,face] of Object.entries(e.faces||{})){const f=FACES[key];if(!f)continue;let vertices=f.v.map(v=>v.map((q,i)=>(from[i]+q*(to[i]-from[i]))/16));if(e.rotation?.origin&&['x','y','z'].includes(e.rotation.axis))vertices=vertices.map(v=>rotation(v,e.rotation.origin.map(n=>n/16),e.rotation.axis,Number(e.rotation.angle)||0,e.rotation.rescale));if(choice.x)vertices=vertices.map(v=>rotation(v,[.5,.5,.5],'x',-choice.x));if(choice.y)vertices=vertices.map(v=>rotation(v,[.5,.5,.5],'y',-choice.y));const path=resolveTexture(face.texture,m.textures||{});const t=await this.texture(path);const uv=face.uv||defaultUV(key,from,to);const tint=(/^(water|bubble_column)$/.test(name)&&this.pack?.png?.[path])?[.32,.57,.95]:face.tintindex!==undefined&&this.pack?.png?.[path]?[.53,.76,.38]:[1,1,1];out.push({vertices,uv,t,tint,side:key,shade:e.shade===false?1:f.shade,cull:face.cullface&&faceDirection(face.cullface,choice),turn:Math.round((face.rotation||0)/90)});}}}return out;}
}
function faceDirection(key,choice){
 let v=FACES[key]?.n;
 if(!v||!choice.x&&!choice.y)return v;
 if(choice.x)v=rotation(v,[0,0,0],'x',-choice.x);
 if(choice.y)v=rotation(v,[0,0,0],'y',-choice.y);
 return v.map(Math.round);
}
function opaque(name,faces){return faces.length===6&&faces.every(f=>f.cull)&&!/(glass|leaves|ice|water|lava|slime|honey|portal|barrier|light|spawner|grate|cobweb|pane)/.test(name);}
function emit(out,face,x,y,z){const {vertices,t,uv,tint,shade}=face;const corners=[[uv[0],uv[1]],[uv[2],uv[1]],[uv[2],uv[3]],[uv[0],uv[3]]];for(const i of [0,1,2,0,2,3]){const p=vertices[i],u=corners[(i+(face.turn||0))&3];out.push(p[0]+x,p[1]+y,p[2]+z,(t.x+.25+clamp(u[0],0,16)*31.5/16)/2048,(t.y+.25+clamp(u[1],0,16)*31.5/16)/2048,tint[0]*shade,tint[1]*shade,tint[2]*shade);}}
function entityBox(out,e,part,tile,rect){const [x,y,z]=e.pos;for(const [key,f] of Object.entries(FACES)){const vertices=f.v.map(v=>v.map((q,i)=>part[0][i]+q*(part[1][i]-part[0][i]))).map(v=>rotation(v,[0,0,0],'y',(e.yaw||0)*180/Math.PI));const raw=rect?.[key]||rect?.south||[0,0,tile.sourceWidth||16,tile.sourceHeight||16];const uv=raw.map((v,i)=>v*16/(i%2?(tile.sourceHeight||16):(tile.sourceWidth||16)));emit(out,{vertices,t:tile,uv,tint:[1,1,1],shade:f.shade},x,y,z);}}
function skinRect(u,v,w,h,d){return {up:[u+d,v,u+d+w,v+d],down:[u+d+w,v,u+d+2*w,v+d],west:[u,v+d,u+d,v+d+h],north:[u+d,v+d,u+d+w,v+d+h],east:[u+d+w,v+d,u+2*d+w,v+d+h],south:[u+2*d+w,v+d,u+2*d+2*w,v+d+h]};}
function entityMesh(out,e,marker,tile){const w=e.width,h=e.height;if(!tile){entityBox(out,e,[[-w/2,0,-w/2],[w/2,h,w/2]],marker);return;}const creeper=e.name==='creeper',thin=/skeleton|stray/.test(e.name),head=h*(creeper?.28:.25),base=h-head;entityBox(out,e,[[-w*.42,base,-w*.42],[w*.42,h,w*.42]],tile,skinRect(0,0,8,8,8));entityBox(out,e,[[-w*.32,h*.34,-w*.20],[w*.32,base,w*.20]],tile,skinRect(16,16,8,12,4));const legW=w*(thin?.13:.22);for(const side of [-1,1]){const c=side*w*.17;entityBox(out,e,[[c-legW,0,-w*.20],[c+legW,h*.34,w*.20]],tile,skinRect(0,16,4,12,4));if(!creeper){const arm=side*w*.48;entityBox(out,e,[[arm-legW,h*.34,-w*.20],[arm+legW,base,w*.20]],tile,skinRect(40,16,4,12,4));}}}
// Each quad costs 6 vertices × 8 floats. Include entities in the same limit.
// Count exposed faces before allocating and keep complete nearby distance
// bands. All camera angles share the same geometry, even during a drag.
const QUADS_GL=48000,QUADS_CPU=12000,QUADS_MIN=4096;
class VertexBuffer{
 constructor(quads){this.data=new Float32Array(quads*48);this.length=0;}
 push(x,y,z,u,v,r,g,b){
  const i=this.length,d=this.data;
  if(i+8>d.length)throw RangeError('Invalid vertex count.');
  d[i]=x;d[i+1]=y;d[i+2]=z;d[i+3]=u;d[i+4]=v;d[i+5]=r;d[i+6]=g;d[i+7]=b;this.length+=8;
 }
}
// Draw real, sampled terrain using the same texture atlas as the near mesh.
// Spend only the remaining face budget, coarsening the grid on weak devices.
function horizon(frame,models,available,inner=frame.n/2){
 const far=frame.far,empty={faces:[],extent:0};
 if(!far||!available||far.step!==(far.range===512?16:8)||![64,128,192,256,512].includes(far.range)||
    far.width!==2*far.range/far.step+1||far.heights?.length!==far.width**2)return empty;
 const {range,width,heights}=far,edge=width>>1;
 const ground=far.ground?.length===heights.length?far.ground:heights;
 const roof=far.ceiling?.length===heights.length?far.ceiling:null;
 const height=v=>Math.floor(v/4096)-(v>=4194304?1536:20);
 const bounds=(offset,half)=>[Math.max(-range-.5,offset-half),Math.min(range+.5,offset+half)];
 // Retain a lower-resolution copy of both layers instead of throwing the
 // floor away when the sky-facing surface happens to be a ceiling.
 for(const stride of [1,2,4,8]){
  const faces=[],sides=[],half=stride*far.step/2;
  let extent=0;
  function addLayer(data,overhead){
   const sample=(x,z)=>Math.abs(x)>edge||Math.abs(z)>edge?0:data[(z+edge)*width+x+edge];
   for(let z=-edge;z<=edge;z+=stride)for(let x=-edge;x<=edge;x+=stride){
    const value=sample(x,z);
    if(!Number.isSafeInteger(value)||value<4096)continue;
    const id=value%4096,h=height(value)-(overhead?1:0),model=models[id];
    if(!model?.length||h< -384||h>60)continue;
    const dx=x*far.step,dz=z*far.step,d=Math.max(Math.abs(dx),Math.abs(dz));
    const center=h<0||h>frame.h?0:inner;
    if(d+half<=center)continue;
    let [left,right]=bounds(dx,half),[back,front]=bounds(dz,half);
    const regions=[];
    if(!center)regions.push([left,right,back,front]);
    else{
     if(left< -center)regions.push([left,Math.min(-center,right),back,front]);
     if(right>center)regions.push([Math.max(center,left),right,back,front]);
     if(front>center)regions.push([Math.max(-center,left),Math.min(center,right),Math.max(center,back),front]);
     if(back< -center)regions.push([Math.max(-center,left),Math.min(center,right),back,Math.min(-center,front)]);
    }
    const side=overhead?'down':'up',surface=model.find(f=>f.side===side)||model[0];
    for(const [x0,x1,z0,z1] of regions){
     if(x0>=x1||z0>=z1)continue;
     faces.push({surface,side,x0,x1,z0,z1,lo:h,h});extent=Math.max(extent,d);
    }
    if(d-half<center||overhead)continue;
    for(const side of ['north','south','west','east']){
     const v=FACES[side].n,other=sample(x+v[0]*stride,z+v[2]*stride);
     if(!other)continue;
     const lo=other===1?h-1:height(other);
     if(lo>=h)continue;
     sides.push({surface:model.find(f=>f.side===side)||surface,side,x0:left,x1:right,z0:back,z1:front,lo,h});
    }
   }
  }
  addLayer(ground,false);
  if(roof)addLayer(roof,true);
  if(faces.length>available)continue;
  // Prioritize nearby cliffs rather than losing all vertical geometry.
  const distance=f=>Math.max(Math.abs(f.x0+f.x1),Math.abs(f.z0+f.z1));
  if(sides.length>available-faces.length)sides.sort((a,b)=>distance(a)-distance(b));
  for(const f of sides){if(faces.length===available)break;faces.push(f);}
  return {faces,extent};
 }
 return empty;
}
function emitHorizon(out,plan,center){
 for(const {surface,side,x0,x1,z0,z1,lo,h} of plan.faces){
  const vertices=FACES[side].v.map(([x,y,z])=>[x?x1:x0,y?h:lo,z?z1:z0]);
  emit(out,{...surface,vertices,shade:FACES[side].shade},center,0,center);
 }
}
function buildMesh(frame,models,marker,entityTiles=new Map(),budget=QUADS_GL){
 const {n,h,cells,palette}=frame;
 if(!Number.isInteger(n)||!Number.isInteger(h)||n<1||h<1||n>65||h>32||cells?.length!==n*n*h)
  throw Error('Incomplete terrain frame.');
 if(frame.eye&&(!Array.isArray(frame.eye)||frame.eye.length!==3||!frame.eye.every(Number.isFinite)))throw Error('Invalid terrain camera.');
 const limit=clamp(Math.floor(budget)||QUADS_CPU,QUADS_MIN,QUADS_GL);
 const eye=frame.eye||[n/2,h/2,n/2];
 const cx=clamp(Math.floor(eye[0]),0,n-1),cy=clamp(Math.floor(eye[1]),0,h-1),cz=clamp(Math.floor(eye[2]),0,n-1);
 // A circular cut left holes at the corners of the square distant mesh.
 // In wide mode keep complete columns all the way to the next tile.
 const distance=(x,y,z)=>frame.far?Math.max(Math.abs(x-cx),Math.abs(z-cz))**2:(x-cx)**2+(y-cy)**2+(z-cz)**2;
 const costs=new Float64Array(2*n*n+h*h+1),visible=new Array(cells.length);
 // Culling only depends on the six neighbours. Reuse the same face list for
 // repeated farm blocks instead of allocating arrays for every occurrence.
 const directions=Object.values(FACES).map(f=>f.n);
 const info=models.map((faces,k)=>({
  solid:opaque(palette[k],faces),same:/water|glass|ice|lava/.test(palette[k]),
  bits:faces.map(f=>f.cull?1<<directions.findIndex(v=>v.every((q,j)=>q===f.cull[j])):0),
  cull:faces.some(f=>f.cull),byMask:[faces]
 }));
 let total=0,i=0;
 for(let y=0;y<h;y++)for(let z=0;z<n;z++)for(let x=0;x<n;x++,i++){
  const k=cells[i],m=info[k];
  if(k<2||!m||!models[k].length)continue;
  let mask=0;
  if(m.cull){
   for(let j=0;j<6;j++){
    const v=directions[j],X=x+v[0],Y=y+v[1],Z=z+v[2];
    if(X<0||X>=n||Y<0||Y>=h||Z<0||Z>=n){
     if(frame.far&&m.solid)mask|=1<<j;
     continue;
    }
    const other=cells[(Y*n+Z)*n+X];
    if(info[other]?.solid||(other===k&&m.same)||(other===1&&m.solid&&frame.far))mask|=1<<j;
   }
  }
  const faces=m.byMask[mask]??=models[k].filter((_,j)=>!(m.bits[j]&mask));
  if(!faces.length)continue;
  visible[i]=faces;
  costs[distance(x,y,z)]+=faces.length;total+=faces.length;
 }
 const actors=[];
 for(const actor of (frame.entities||[]).slice(0,128)){
  if(!Array.isArray(actor?.pos)||actor.pos.length!==3||!actor.pos.every(Number.isFinite))continue;
  const tile=entityTiles.get(actor.name),cost=!tile?6:actor.name==='creeper'?24:36;
  const d=distance(...actor.pos.map((v,j)=>clamp(Math.floor(v),0,(j===1?h:n)-1)));
  actors.push({actor,tile,cost,d});costs[d]+=cost;total+=cost;
 }
 // Reserve distant geometry even when the foreground exhausts the budget.
 // Account for the actual cost of sparse horizons on small devices.
 const room=frame.far?Math.floor(limit/4):0;
 const preliminary=horizon(frame,models,room);
 const nearLimit=limit-(total+preliminary.faces.length<=limit?0:room);
 let cutoff=Infinity,size=0;
 for(let d=0;d<costs.length;d++){
  if(size+costs[d]>nearLimit){cutoff=d;break;}
  size+=costs[d];
 }
 // If even the first populated band is huge, draw complete blocks within
 // that band. A single oversized model can never grow the buffer.
 const partial=!size&&Number.isFinite(cutoff);
 const inner=Number.isFinite(cutoff)?Math.max(.5,Math.min(n/2,Math.sqrt(cutoff)-.5)):n/2;
 const nearSize=partial?nearLimit:size;
 const far=Number.isFinite(cutoff)?horizon(frame,models,limit-nearSize,inner):preliminary;
 const out=new VertexBuffer(nearSize+far.faces.length);
 let remaining=nearSize;
 const fits=(d,cost)=>cost<=remaining&&(d<cutoff||(partial&&d===cutoff));
 for(const {actor,tile,d,cost} of actors){
  if(!fits(d,cost))continue;
  entityMesh(out,actor,marker,tile);remaining-=cost;
 }
 i=0;
 for(let y=0;y<h;y++)for(let z=0;z<n;z++)for(let x=0;x<n;x++,i++){
  const faces=visible[i];
  if(!faces||!fits(distance(x,y,z),faces.length))continue;
  for(const f of faces)emit(out,f,x,y,z);
  remaining-=faces.length;
 }
 emitHorizon(out,far,n/2);
 const reduced=Number.isFinite(cutoff);
 const range=Math.floor(n/2);
 return {verts:out.data.subarray(0,out.length),reduced,total:total+far.faces.length,quads:out.length/48,extent:far.extent,
  range:reduced?Math.max(1,Math.min(range,Math.floor(Math.sqrt(cutoff))-(frame.far?1:0))):range};
}
function mesh(frame,models,marker,entityTiles){
 return buildMesh(frame,models,marker,entityTiles).verts;
}
function shader(gl,type,source){const s=gl.createShader(type);gl.shaderSource(s,source);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error('WebGL shader: '+gl.getShaderInfoLog(s));return s;}
// Perspective-correct CPU fallback. Uses the same models and texture atlas.
function softwareFrame(ctx,w,h,verts,atlas,frame,yawOffset=0,pitchOffset=0){
 const image=ctx.createImageData(w,h),pixels=image.data,depth=new Float32Array(w*h);depth.fill(Infinity);
 for(let i=0;i<pixels.length;i+=4){pixels[i]=133;pixels[i+1]=184;pixels[i+2]=232;pixels[i+3]=255;}
 const yaw=frame.yaw+yawOffset,pitch=clamp(frame.pitch+pitchOffset,-Math.PI/2,Math.PI/2),sy=Math.sin(yaw),cy=Math.cos(yaw),sp=Math.sin(pitch),cp=Math.cos(pitch),forward=[-sy*cp,sp,-cy*cp],right=[cy,0,-sy],up=[sy*sp,cp,cy*sp],scale=h/2/Math.tan(Math.PI/5),eye=frame.eye,tex=atlas.data,near=.055;
 const fogLength=frame.far?Math.max(100,frame.far.range*1.55):51;
 const dot=(x,y,z,a)=>x*a[0]+y*a[1]+z*a[2];
 function vertex(i){const x=verts[i]-eye[0],y=verts[i+1]-eye[1],z=verts[i+2]-eye[2];return [dot(x,y,z,right),dot(x,y,z,up),dot(x,y,z,forward),verts[i+3],verts[i+4]];}
 const intersect=(a,b)=>{const t=(near-a[2])/(b[2]-a[2]);return a.map((v,i)=>v+(b[i]-v)*t);};
 function triangle(a,b,c,r,g,blue){const pts=[a,b,c].map(v=>[w/2+scale*v[0]/v[2],h/2-scale*v[1]/v[2],1/v[2],v[3]/v[2],v[4]/v[2]]),[p,q,s]=pts;
  const x0=Math.max(0,Math.floor(Math.min(p[0],q[0],s[0]))),x1=Math.min(w-1,Math.ceil(Math.max(p[0],q[0],s[0]))),y0=Math.max(0,Math.floor(Math.min(p[1],q[1],s[1]))),y1=Math.min(h-1,Math.ceil(Math.max(p[1],q[1],s[1])));if(x0>x1||y0>y1)return;
  const area=(q[1]-s[1])*(p[0]-s[0])+(s[0]-q[0])*(p[1]-s[1]);if(Math.abs(area)<1e-6)return;const inv=1/area;
  for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){const u=((q[1]-s[1])*(x+.5-s[0])+(s[0]-q[0])*(y+.5-s[1]))*inv,v=((s[1]-p[1])*(x+.5-s[0])+(p[0]-s[0])*(y+.5-s[1]))*inv,t=1-u-v;if(u<0||v<0||t<0)continue;const iz=u*p[2]+v*q[2]+t*s[2],z=1/iz,at=y*w+x;if(z>=depth[at])continue;const tx=clamp(Math.floor((u*p[3]+v*q[3]+t*s[3])*z*atlas.width),0,atlas.width-1),ty=clamp(Math.floor((u*p[4]+v*q[4]+t*s[4])*z*atlas.height),0,atlas.height-1),k=(ty*atlas.width+tx)*4;if(tex[k+3]<90)continue;depth[at]=z;const fog=clamp((z-14)/fogLength,0,1),k2=at*4;pixels[k2]=tex[k]*r*(1-fog)+133*fog;pixels[k2+1]=tex[k+1]*g*(1-fog)+184*fog;pixels[k2+2]=tex[k+2]*blue*(1-fog)+232*fog;}
 }
 for(let i=0;i<verts.length;i+=24){const a=vertex(i),b=vertex(i+8),c=vertex(i+16);if(a[2]<near&&b[2]<near&&c[2]<near)continue;let poly=[];const points=[a,b,c];for(let j=0;j<3;j++){const cur=points[j],prev=points[(j+2)%3];if((cur[2]>=near)!==(prev[2]>=near))poly.push(intersect(prev,cur));if(cur[2]>=near)poly.push(cur);}for(let j=1;j+1<poly.length;j++)triangle(poly[0],poly[j],poly[j+1],verts[i+5],verts[i+6],verts[i+7]);}
 ctx.putImageData(image,0,0);
}
class Renderer{
 constructor(canvas,signal,software=false){
  this.canvas=canvas;this.signal=signal;this.renewAt=0;this.memoryUntil=0;
  const gl=this.gl=software?null:canvas.getContext('webgl',{alpha:false,antialias:false,preserveDrawingBuffer:true});this.modelCache=new Map();this.yawOffset=0;this.pitchOffset=0;if(!gl){this.ctx=canvas.getContext('2d');if(!this.ctx)throw Error('No supported browser rendering context.');this.software=true;return;}const p=this.program=gl.createProgram();const vs=shader(gl,gl.VERTEX_SHADER,`attribute vec3 aPosition;attribute vec2 aUV;attribute vec3 aColor;uniform vec3 uEye,uRight,uUp,uForward;uniform vec2 uScale;varying vec2 vUV;varying vec3 vColor;varying float vDepth;void main(){vec3 d=aPosition-uEye;float z=dot(d,uForward);gl_Position=vec4(dot(d,uRight)*uScale.x,dot(d,uUp)*uScale.y,z*1.0001-0.101,z);vUV=aUV;vColor=aColor;vDepth=z;}`);const fs=shader(gl,gl.FRAGMENT_SHADER,`precision mediump float;uniform sampler2D uAtlas;uniform float uFogEnd;varying vec2 vUV;varying vec3 vColor;varying float vDepth;void main(){vec4 t=texture2D(uAtlas,vUV);if(t.a<0.35)discard;vec3 col=t.rgb*vColor;float fog=smoothstep(14.0,uFogEnd,vDepth);gl_FragColor=vec4(mix(col,vec3(.52,.72,.91),fog),1.0);}`);gl.attachShader(p,vs);gl.attachShader(p,fs);gl.linkProgram(p);if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error('Could not initialize WebGL.');gl.deleteShader(vs);gl.deleteShader(fs);this.buf=gl.createBuffer();this.texture=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,this.texture);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);gl.enable(gl.DEPTH_TEST);gl.clearColor(.52,.72,.91,1);this.count=0;this.modelCache=new Map();this.yawOffset=0;this.pitchOffset=0;}
 // Force a fresh pack on the next request after a decode failure cools down.
 have(){return this.renewAt&&Date.now()>=this.renewAt?'':this.packKey||'';}
 checkGPU(){
  if(this.gl&&(this.gl.isContextLost?.()||this.gl.getError?.()))throw Error('Graphics context unavailable.');
 }
 async frame(frame){
  if(this.signal.aborted)return;
  const pack=frame.assets,ready=!!frame.packKey;
  if(ready&&!pack&&(!this.assets||frame.packKey!==this.packKey||this.assets.version!==frame.version)){
   this.packKey='';throw Object.assign(Error('Refreshing missing texture pack.'),{code:'PACK_MISS'});
  }
  const recovered=pack&&this.assets?.missingPaths?.size&&[...this.assets.missingPaths].some(p=>pack.png?.[p]);
  if(!this.assets||recovered||this.assets.version!==frame.version||this.ready!==ready||((this.modelCache.size>3000||this.assets.tiles>3500||this.renewAt&&Date.now()>=this.renewAt)&&pack)){
   this.renewAt=0;
   this.assets=new Assets(frame.version,this.signal);this.modelCache.clear();this.uploaded=0;this.ready=ready;
  }
  if(pack)this.assets.use(pack);

  const models=[];
  for(let start=0;start<frame.palette.length;start+=64){
   if(this.signal.aborted)return;
   const group=await Promise.all(frame.palette.slice(start,start+64).map(async(name,i)=>{
    const props=frame.states?.[start+i]||{},key=name+JSON.stringify(props);
    if(!this.modelCache.has(key))this.modelCache.set(key,await this.assets.block(name,props));
    return this.modelCache.get(key);
   }));
   models.push(...group);
  }
  if(this.signal.aborted)return;
  const entityTiles=new Map();
  await Promise.all([...new Set((frame.entities||[]).map(e=>e.name))].map(async name=>{
   const t=await this.assets.entity(name);if(t)entityTiles.set(name,t);
  }));
  if(this.signal.aborted)return;
  if((this.assets.broken||ready&&this.assets.previewCount)&&!this.renewAt)this.renewAt=Date.now()+20000;
  const gl=this.gl;
  this.checkGPU();
  const build=limit=>buildMesh(frame,models,this.assets.marker,entityTiles,limit);
  let geometry;
  try{geometry=build(Date.now()<this.memoryUntil?QUADS_MIN:this.software?QUADS_CPU:QUADS_GL);}
  catch(error){
   if(error?.name!=='RangeError')throw error;
   this.memoryUntil=Date.now()+30000;geometry=build(QUADS_MIN);
  }
  const {verts}=geometry;
  this.detail={extent:geometry.extent,range:geometry.range,reduced:geometry.reduced,total:geometry.total,quads:geometry.quads};
  if(this.software){
   this.verts=verts;
   if(this.uploaded!==this.assets.tiles){
    const rows=Math.ceil(this.assets.tiles/64)*32;
    const image=this.assets.ctx.getImageData(0,0,2048,rows);
    this.atlas={data:image.data,width:2048,height:2048};
   }
  }else{
   gl.bindBuffer(gl.ARRAY_BUFFER,this.buf);gl.bufferData(gl.ARRAY_BUFFER,verts,gl.DYNAMIC_DRAW);this.count=verts.length/8;
   if(this.uploaded!==this.assets.tiles){
    gl.bindTexture(gl.TEXTURE_2D,this.texture);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,this.assets.canvas);
   }
  }
  this.uploaded=this.assets.tiles;this.last=frame;this.draw();
  this.packKey=frame.packKey||'';
 }
 size(maxW,maxH,scale){
  const cw=this.canvas.clientWidth||320,ch=this.canvas.clientHeight||180;
  const factor=Math.min(scale,maxW/cw,maxH/ch);
  return [Math.max(1,Math.round(cw*factor)),Math.max(1,Math.round(ch*factor))];
 }
 draw(){if(!this.last||this.signal.aborted)return;if(this.software){const canvas=this.canvas,[w,h]=this.size(640,640,1);if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}softwareFrame(this.ctx,w,h,this.verts,this.atlas,this.last,this.yawOffset,this.pitchOffset);return;}const gl=this.gl,p=this.program,f=this.last,canvas=this.canvas;const [w,h]=this.size(1920,1080,Math.min(globalThis.devicePixelRatio||1,2));if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}gl.viewport(0,0,w,h);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);gl.useProgram(p);gl.bindBuffer(gl.ARRAY_BUFFER,this.buf);for(const [name,size,offset] of [['aPosition',3,0],['aUV',2,12],['aColor',3,20]]){const i=gl.getAttribLocation(p,name);gl.enableVertexAttribArray(i);gl.vertexAttribPointer(i,size,gl.FLOAT,false,32,offset);}const yaw=f.yaw+this.yawOffset,pitch=clamp(f.pitch+this.pitchOffset,-Math.PI/2,Math.PI/2);const sy=Math.sin(yaw),cy=Math.cos(yaw),sp=Math.sin(pitch),cp=Math.cos(pitch),v=(name,a)=>gl.uniform3fv(gl.getUniformLocation(p,name),a);v('uEye',f.eye);v('uForward',[-sy*cp,sp,-cy*cp]);v('uRight',[cy,0,-sy]);v('uUp',[sy*sp,cp,cy*sp]);const scale=1/Math.tan(Math.PI/5);gl.uniform2f(gl.getUniformLocation(p,'uScale'),scale/(w/h),scale);gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,this.texture);gl.uniform1i(gl.getUniformLocation(p,'uAtlas'),0);gl.uniform1f(gl.getUniformLocation(p,'uFogEnd'),f.far?14+Math.max(100,f.far.range*1.55):65);gl.drawArrays(gl.TRIANGLES,0,this.count);this.checkGPU();}
 dispose(){if(this.software){this.last=null;this.verts=null;this.atlas=null;this.assets=null;this.modelCache.clear();this.ctx.clearRect(0,0,this.canvas.width,this.canvas.height);return;}const gl=this.gl;gl.deleteBuffer(this.buf);gl.deleteTexture(this.texture);gl.deleteProgram(this.program);this.last=null;this.count=0;this.assets=null;this.modelCache.clear();gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);}
}
return {Renderer,Assets,modelsFor,entityPath,choose,condition,defaultUV,resolveTexture,mesh,buildMesh,rotation,opaque,softwareFrame};})();
if(typeof module!=='undefined')module.exports=VanillaView;
