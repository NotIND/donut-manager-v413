'use strict';
// Read the packet version's own block states. The existing Bedrock installation
// ships minecraft-data, including the Bedrock-to-Java block property mappings.
const path=require('node:path');
const ROOT=path.resolve(__dirname,'../.runtime/bedrock/node_modules/minecraft-data');
const shared=new Map();
const ASSET_VERSION='1.21.11';
const AIR=Object.freeze({name:'air',states:{}});
const UNKNOWN=Object.freeze({name:'unknown',states:{}});

// Bedrock's network block identifier is FNV-1a of canonical little-endian NBT.
// Only local, trusted registry entries are serialized here.
function networkId({name,states={}}){
 let h=0x811c9dc5;
 const add=b=>{h=Math.imul(h^(b&255),16777619);};
 function str(s){const bytes=Buffer.from(s);add(bytes.length);add(bytes.length>>8);for(const b of bytes)add(b);}
 add(10);str('');add(8);str('name');str(name.includes(':')?name:'minecraft:'+name);add(10);str('states');
 for(const k of Object.keys(states).sort()){
  const {type,value}=states[k];
  if(type==='int'){add(3);str(k);for(let i=0;i<4;i++)add(value>>>(8*i));}
  else if(type==='byte'){add(1);str(k);add(value);}
  else if(type==='string'){add(8);str(k);str(value);}
  else throw Error('Unsupported Bedrock state type.');
 }
 add(0);add(0);return h>>>0;
}
const alias={grass:'grass_block',grass_path:'dirt_path',flowing_water:'water',flowing_lava:'lava',
 lit_furnace:'furnace',lit_redstone_ore:'redstone_ore',lit_redstone_lamp:'redstone_lamp',reeds:'sugar_cane',
 wooden_door:'oak_door',wooden_slab:'oak_slab',web:'cobweb',standing_sign:'oak_sign',mob_spawner:'spawner',
 piston_arm_collision:'piston_head',undyed_shulker_box:'shulker_box',normal_stone_slab:'stone_slab',
 grass_path_block:'dirt_path',frame:'item_frame',glow_frame:'glow_item_frame',standing_banner:'white_banner',
 wall_banner:'white_wall_banner',wall_sign:'oak_wall_sign',wooden_button:'oak_button',wooden_pressure_plate:'oak_pressure_plate',
 trapdoor:'oak_trapdoor',fence:'oak_fence',fence_gate:'oak_fence_gate',golden_rail:'powered_rail',portal:'nether_portal',
 underwater_torch:'torch',lit_redstone_torch:'redstone_torch',unlit_redstone_torch:'redstone_torch',
 unpowered_repeater:'repeater',powered_repeater:'repeater',unpowered_comparator:'comparator',powered_comparator:'comparator',
 lit_smoker:'smoker',lit_blast_furnace:'blast_furnace',lit_deepslate_redstone_ore:'deepslate_redstone_ore',
 sticky_piston_arm_collision:'piston_head',moving_block:'moving_piston',snow_layer:'snow',bed:'red_bed',
 hardened_clay:'terracotta',slime:'slime_block',magma:'magma_block',noteblock:'note_block',end_bricks:'end_stone_bricks',
 melon_block:'melon',quartz_ore:'nether_quartz_ore',waterlily:'lily_pad',yellow_flower:'dandelion'};
function translate(row,table){
 if(!row)return UNKNOWN;
 let name=row.name.replace(/^minecraft:/,'');
 if(['air','cave_air','void_air','structure_void'].includes(name))return AIR;
 const attrs=row.states||{},keys=Object.keys(attrs).sort();
 const pairs=keys.map(k=>k+'='+(attrs[k]?.value??attrs[k])).join(',');
 const raw=Object.keys(attrs).map(k=>k+'='+(attrs[k]?.value??attrs[k])).join(',');
 const mapped=table['minecraft:'+name+'['+pairs+']']??table['minecraft:'+name+'['+raw+']'];
 const match=typeof mapped==='string'&&mapped.match(/^(?:minecraft:)?([a-z0-9_]+)(?:\[(.*)\])?$/);
 if(match){
  const states=Object.fromEntries((match[2]||'').split(',').filter(Boolean).map(x=>x.split('=')));
  return {name:match[1],states};
 }
 const states={};
 for(const k of keys){
  const key=k.replace(/^minecraft:/,'');
  const val=attrs[k]?.value??attrs[k];
  if(key==='facing_direction')states.facing=['down','up','north','south','west','east'][val];
  else if(key==='cardinal_direction'||key==='block_face')states.facing=val;
  else if(key==='vertical_half')states.type=val;
  else if(key==='upside_down_bit')states.half=val?'top':'bottom';
  else if(key==='pillar_axis')states.axis=val;
  else if(key==='weirdo_direction')states.facing=['east','west','south','north'][val];
  else if(key==='growth')states.age=val;
  else if(key==='liquid_depth')states.level=val;
  else states[key]=attrs[k]?.type==='byte'?!!val:val;
 }
 if(name.startsWith('lit_'))states.lit=true;
 if(name.startsWith('powered_'))states.powered=true;
 if(/^(.+)_double_slab$/.test(name)){name=name.replace('_double_slab','_slab');states.type='double';}
 if(/_standing_sign$/.test(name))name=name.replace('_standing_sign','_sign');
 if(/^hard_(?:[a-z_]+_)?glass(?:_pane)?$/.test(name))name=name.slice(5);
 if(name.endsWith('_stairs'))Object.assign(states,{shape:'straight',...states});
 name=alias[name]||name;
 return /^[a-z0-9_]+$/.test(name)?{name,states}:UNKNOWN;
}
function palette(rows,table={},hashed=false){
 if(!Array.isArray(rows)||!rows.length)throw Error('Missing Bedrock block registry.');
 const ids=hashed?new Map():null,cache=new Map();
 if(ids)for(let i=0;i<rows.length;i++)ids.set(networkId(rows[i]),i);
 return id=>{
  const index=ids?ids.get(id>>>0):id;
  if(index==null||!rows[index])return UNKNOWN;
  if(!cache.has(index))cache.set(index,translate(rows[index],table));
  return cache.get(index);
 };
}
// Some translators deliver canonical hashed block IDs in an otherwise
// indexed session (or the reverse). Only try the opposite registry for
// an unmapped ID, and only when the number belongs to that representation.
function adaptivePalette(rows,table,hashed){
 const primary=palette(rows,table,hashed);
 let secondary;
 return id=>{
  const known=primary(id);
  if(known!==UNKNOWN||!Number.isInteger(id))return known;
  const n=id>>>0;
  if(hashed?n>=rows.length:n<65536)return UNKNOWN;
  secondary??=palette(rows,table,!hashed);
  return secondary(n);
 };
}
function registry(version,hashed){
 const key=version+'/'+!!hashed;
 if(shared.has(key))return shared.get(key);
 const data=require(ROOT)('bedrock_'+version);
 let table=data?.blockMappings?.bedrockToJava||data?.blockMappings?.blocksB2J||{};
 try{
  const dir=path.join(ROOT,'minecraft-data/data');
  const file=require(path.join(dir,'dataPaths.json')).bedrock[version].blocksB2J;
  if(/^bedrock\/[0-9.]+$/.test(file))table=require(path.join(dir,file,'blocksB2J.json'));
 }catch{} // Old installs still have native states and the aliases above.
 const resolve=adaptivePalette(data?.blockStates,table,hashed);
 shared.set(key,resolve);
 return resolve;
}
module.exports={registry,adaptivePalette,networkId,translate,palette,ASSET_VERSION,AIR,UNKNOWN};
