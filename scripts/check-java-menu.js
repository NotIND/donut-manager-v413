'use strict';
// Host-side check against the actual installed Java serializer and NBT encoder.
const assert=require('node:assert/strict');const {createRequire}=require('node:module');const C=require('../src/custom-click');
try{const req=createRequire(require.resolve('mineflayer/package.json'));const protocol=req('minecraft-protocol');const serializer=protocol.createSerializer({state:'play',isServer:false,version:'1.21.11'});// Exercise the installed Mineflayer settings writer without opening a connection.
 const fake={_client:{on(){},write(name,params){
  assert.equal(name,'settings');assert.equal(params.viewDistance,32);
  const bytes=serializer.createPacketBuffer({name,params});
  const decoded=protocol.createDeserializer({state:'play',isServer:true,version:'1.21.11'}).parsePacketBuffer(bytes).data;
  assert.equal(decoded.name,'settings');assert.equal(decoded.params.viewDistance,32);
  console.log('Java 1.21.11 view distance 32 round-tripped.');
 }}};
 req('./lib/plugins/settings')(fake,{viewDistance:12});fake.setSettings({viewDistance:32});
 const c={serializer,writeRaw(){throw Error('No network send permitted in codec check');}};const payload={type:'compound',value:{enabled:{type:'byte',value:1}}};const actual=C.anonymous(payload);assert.deepEqual(actual,Buffer.from([10,1,0,7,101,110,97,98,108,101,100,1,0]));const id='example:click';const b=C.packet(c,id,payload);assert.ok(b.subarray(-(actual.length+1)).equals(Buffer.concat([C.varint(actual.length),actual])));const empty=C.packet(c,id,null);assert.deepEqual(empty.subarray(-2),Buffer.from([1,0]));console.log('Java 1.21.11 callback packet ID, anonymous NBT and length prefix checked; no packets sent.');}catch(e){console.error('Java menu codec check failed:',e.message);process.exitCode=1;}
