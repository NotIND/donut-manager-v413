'use strict';
// Offline generated terrain and PNGs. Never logs in or contacts an external host.
const zlib=require('node:zlib'),{EventEmitter}=require('node:events'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {buildServer}=require('../src/server'),{Store}=require('../src/store'),{Manager}=require('../src/manager');
const {palette}=require('../src/bedrock-palette'),{slot}=require('../src/bedrock-world');
const names=['air','stone','oak_planks','iron_block','red_concrete','blue_concrete','gold_block','grass_block','dirt','glass','sand','deepslate','bricks','quartz_block','coal_block','copper_block'];
const rows=names.map(name=>({name,states:{}}));
const colors=[[0,0,0],[126,128,133],[180,135,90],[210,216,225],[183,66,51],[57,111,210],[237,191,39],[86,162,72],[120,82,61],[132,211,239],[228,209,144],[74,74,78],[145,86,65],[227,221,209],[44,45,48],[200,111,64]];
function tile(rgb){
 const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b;};
 function part(type,data){const body=Buffer.concat([Buffer.from(type),data]);return Buffer.concat([u32(data.length),body,u32(zlib.crc32(body))]);}
 const pixels=[];
 for(let y=0;y<16;y++){pixels.push(0);for(let x=0;x<16;x++){const d=(x*x*29+y*13+x*y*19)%27-13;pixels.push(...rgb.map(v=>v+d));}}
 return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),part('IHDR',Buffer.concat([u32(16),u32(16),Buffer.from([8,2,0,0,0])])),part('IDAT',zlib.deflateSync(Buffer.from(pixels))),part('IEND',Buffer.alloc(0))]);
}
function bundle(){
 const pieces=[],index=new Map();let offset=0;
 function add(name,value){
  const buf=Buffer.isBuffer(value)?value:Buffer.from(JSON.stringify(value)),head=Buffer.alloc(30);
  head.writeUInt32LE(0x04034b50);index.set(name,{method:0,compressed:buf.length,length:buf.length,local:offset});
  pieces.push(head,buf);offset+=30+buf.length;
 }
 const faces=Object.fromEntries(['up','down','north','south','west','east'].map(side=>[side,{texture:'#all',cullface:side}]));
 add('models/block/cube_all.json',{elements:[{from:[0,0,0],to:[16,16,16],faces}]});
 names.forEach((name,i)=>{
  add('blockstates/'+name+'.json',{variants:{'':{model:'minecraft:block/'+name}}});
  add('models/block/'+name+'.json',{parent:'minecraft:block/cube_all',textures:{all:'minecraft:block/'+name}});
  add('textures/block/'+name+'.png',tile(colors[i]));
 });
 return {buf:Buffer.concat(pieces),index};
}
function terrain(x,y,z){
 if(y<63)return 1;
 if(y===63)return Math.abs(x)<3?2:7;
 if(y>72)return 0;
 if((x===-4||x===4)&&z%5===0)return 3;
 if(z===-13&&Math.abs(x)<12)return 1+Math.abs(2*x+y)%15;
 if(y===64&&Math.abs(x)>4&&Math.abs(x)%2===0)return 6;
 return 0;
}
function section(cx,cy,cz){
 const data=Buffer.alloc(2048);
 for(let x=0;x<16;x++)for(let z=0;z<16;z++)for(let y=0;y<16;y++){
  const pos=slot(x,y,z);
  data[pos>>1]|=terrain(cx*16+x,cy*16+y,cz*16+z)<<((pos&1)*4);
 }
 return Buffer.concat([Buffer.from([9,1,cy&255,9]),data,Buffer.from([32,...names.map((_,i)=>2*i)])]);
}
function setup(){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dm46-fixture-')),store=new Store(dir),data=store.read();
 data.accounts=['java','bedrock'].map((edition,i)=>({id:(i+1).toString().repeat(8)+'-1111-4111-8111-111111111111',name:edition+' test',edition,email:edition+'@example.invalid',viewDistance:8}));
 store.write(data);
 const manager=new Manager(store,{blockRegistry:()=>palette(rows)});
 const position={x:.5,y:64,z:.5,offset(x,y,z){return {x:x+.5,y:y+64,z:z+.5};}};
 const java={version:'1.21.11',entity:{position,yaw:0,pitch:-.13},world:{getColumn(cx,cz){return {getBlockStateId:p=>terrain(cx*16+p.x,p.y,cz*16+p.z)};}},blockAt(p){const stateId=terrain(p.x,p.y,p.z);return {name:names[stateId],stateId};}};
 const bed=new EventEmitter();
 const worldView=new (require('../src/bedrock-world').BedrockWorld)(bed,'1.26.60',()=>true,()=>palette(rows));
 bed.emit('start_game',{player_position:{x:.5,y:65.62,z:.5},rotation:{x:7.448,z:180},runtime_entity_id:1n,dimension:0});
 for(let x=-2;x<=2;x++)for(let z=-2;z<=2;z++)bed.emit('level_chunk',{x,z,dimension:0,sub_chunk_count:3,payload:Buffer.concat([section(x,3,z),section(x,4,z),section(x,5,z)])});
 for(const a of data.accounts)manager.sessions.set(a.id,{id:a.id,status:'ONLINE',edition:a.edition,client:a.edition==='java'?java:bed,worldView:a.edition==='bedrock'?worldView:undefined});
 const vanillaAssets={loaded:new Map([['1.21.11',bundle()]])};
 const server=buildServer({store,manager,vanillaAssets});
 return {manager,server,vanillaAssets,ids:data.accounts.map(a=>a.id),close(){worldView.dispose();server.close();fs.rmSync(dir,{recursive:true,force:true});}};
}
if(require.main===module){
 const app=setup();
 app.server.listen(0,'127.0.0.1',()=>console.log('http://127.0.0.1:'+app.server.address().port));
 process.on('SIGTERM',()=>{app.close();process.exit(0);});
}
module.exports={setup,section,bundle,rows};
