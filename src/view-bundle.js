'use strict';
const crypto=require('node:crypto');
const zlib=require('node:zlib');
const {promisify}=require('node:util');
const compress=promisify(zlib.gzip);
const {safeAsset,safeVersion,readEntry}=require('./vanilla-assets');
const {Assets,modelsFor,resolveTexture,entityPath}=require('../public/viewer');

// Resolve only the models and PNGs referenced by the server's live palette.
// No user-supplied archive paths and no per-texture calls to VPN workers.
async function collect(bundle,frame){
 const json=Object.create(null),png=Object.create(null),images=new Set(),alternates=new Map();
 const materials={nether_portal:'nether_portal',cauldron:'cauldron_side',piston_head:'piston_top',
  moving_piston:'piston_top',grass_block:'grass_block_side',farmland:'farmland',
  enchanting_table:'enchanting_table_side',spawner:'spawner',barrel:'barrel_side',hopper:'hopper_outside',
  water_cauldron:'cauldron_side',lava_cauldron:'cauldron_side',pointed_dripstone:'pointed_dripstone_up_tip'};
 function alternative(name,m,path){
  const particle=resolveTexture(m.textures?.particle,m.textures||{});
  if(particle&&bundle.index.has(particle))return particle;
  // Use a real vanilla material for model-only or renamed block variants.
  const stem=name.replace(/_(stairs|slab|wall|fence|fence_gate|button|pressure_plate)$/,'');
  for(const key of [Object.hasOwn(materials,name)&&materials[name],name,name+'_side',name+'_top',stem,stem+'_planks',stem+'s']){
   if(!key)continue;
   const file='textures/block/'+key+'.png';
   if(file!==path&&bundle.index.has(file)&&!path.startsWith('textures/entity/'))return file;
  }
 }
 let bytes=0;
 const read=name=>{
  if(!safeAsset(name))return null;
  const entry=bundle.index.get(name);
  if(!entry||bytes+entry.length>8*1024*1024)return null;
  bytes+=entry.length;return readEntry(bundle.buf,entry);
 };
 const loader={
  modelCache:new Map(),model:Assets.prototype.model,
  json(name){
   if(!Object.hasOwn(json,name)){
    const b=read(name);
    json[name]=b?JSON.parse(b):null;
   }
   return json[name];
  }
 };
 for(let i=2;i<frame.palette.length;i++){
  const name=frame.palette[i];if(!/^[a-z0-9_]+$/.test(name))continue;
  for(const {m} of await modelsFor(loader,name,frame.states[i]||{})){
   for(const e of m.elements.slice(0,128))for(const f of Object.values(e.faces||{})){
    const file=resolveTexture(f.texture,m.textures||{});
    images.add(file);
    if(file&&!bundle.index.has(file)&&!alternates.has(file))alternates.set(file,alternative(name,m,file));
   }
  }
 }
 for(const actor of frame.entities||[])images.add(entityPath(actor.name));
 for(const name of images){
  if(!name)continue;
  const alt=alternates.get(name);
  const b=read(alt||name);
  if(b)png[name]=b.toString('base64');
 }
 return {json,png,substitutions:[...alternates.values()].filter(Boolean).length};
}
class ViewBundles{
 constructor(vanilla){this.vanilla=vanilla;this.cache=new Map();this.retryPack=new Map();this.failed=new Map();this.bytes=0;}
 warm(version){
  if(!safeVersion(version)||this.vanilla.loaded?.has(version)||this.vanilla.pending?.size||Date.now()<(this.failed.get(version)||0))return;
  this.vanilla.get(version).then(()=>this.failed.delete(version)).catch(()=>this.failed.set(version,Date.now()+60000));
 }
 async frame(frame,have){
  const {version,palette,states,entities}=frame;
  if(!safeVersion(version)||(!frame.known&&!frame.far?.sampled))return frame;
  let bundle=this.vanilla.loaded?.get(version);
  if(!bundle){
   this.warm(version);
   // Never hold a live terrain frame behind the first client download.
   const pending=this.vanilla.pending?.get(version);
   if(pending)bundle=await Promise.race([pending.catch(()=>null),new Promise(r=>setTimeout(()=>r(null),100))]);
   if(!bundle)return {...frame,preparing:!this.failed.has(version)};
  }
  const names=[...new Set((entities||[]).map(e=>entityPath(e.name)).filter(Boolean))].sort();
  const packKey=crypto.createHash('sha256').update(JSON.stringify([version,palette,states,names])).digest('hex').slice(0,24);
  if(have===packKey)return {...frame,packKey};
  let entry=this.cache.get(packKey);
  if(!entry){
   // A broken model or PNG must never block the terrain itself. Keep the
   // failure scoped to this particular palette and retry it after cooldown.
   if(Date.now()<(this.retryPack.get(packKey)||0))return {...frame,assetError:true};
   let assets;
   try{
    assets=await collect(bundle,frame);
    this.retryPack.delete(packKey);
   }catch{
    if(this.retryPack.size>=32)this.retryPack.delete(this.retryPack.keys().next().value);
    this.retryPack.set(packKey,Date.now()+20000);
    return {...frame,assetError:true};
   }
   entry={assets,size:JSON.stringify(assets).length};
   if(entry.size<=4*1024*1024&&!this.cache.has(packKey)){
    while(this.cache.size>=12||this.bytes+entry.size>12*1024*1024){
     const first=this.cache.keys().next().value;this.bytes-=this.cache.get(first).size;this.cache.delete(first);
    }
    this.cache.set(packKey,entry);this.bytes+=entry.size;
   }
  }
  return {...frame,packKey,assets:entry.assets};
 }
 async send(req,res,frame,have){
  const data=await this.frame(frame,have);
  const gzip=/\bgzip\b/i.test(req.headers['accept-encoding']||'');
  const json=JSON.stringify(data);
  const body=gzip?await compress(json,{level:3}):Buffer.from(json);
  if(res.destroyed)return;
  res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Content-Length':body.length,Vary:'Accept-Encoding',...(gzip?{'Content-Encoding':'gzip'}:{})});
  res.end(body);
 }
}
module.exports={ViewBundles,collect};
