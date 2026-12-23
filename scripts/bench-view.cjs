'use strict';
// Local synthetic benchmark. Runs the dashboard API, compressed payload, model
// loader, texture sampling and software renderer without a browser or a login.
const {setup}=require('./view-fixture.cjs'),assert=require('node:assert/strict');
const {Renderer}=require('../public/viewer'),zlib=require('node:zlib');
const {once}=require('node:events');
function surface(w,h){
 const data=new Uint8ClampedArray(w*h*4);
 return {
  createImageData(width,height){return {width,height,data:new Uint8ClampedArray(width*height*4)};},
  getImageData(){return {width:w,height:h,data};},
  putImageData(img){data.set(img.data);},
  fillRect(){},clearRect(){},data,
  drawImage(src,sx,sy,sw,sh,x,y,width,height){
   for(let v=0;v<height;v++)for(let u=0;u<width;u++){
    const i=(y+v)*w*4+(x+u)*4,k=(Math.floor(v*sh/height)+sy)*(1+src.width*3)+1+(sx+Math.floor(u*sw/width))*3;
    data[i]=src.rgb[k];data[i+1]=src.rgb[k+1];data[i+2]=src.rgb[k+2];data[i+3]=255;
   }
  }
 };
}
// Strictly limited to the generated RGB / filter 0 PNG fixtures in view-fixture.cjs.
async function fixtureBitmap(blob){
 const buf=Buffer.from(await blob.arrayBuffer());
 assert.equal(buf.readUInt32BE(16),16);assert.equal(buf.readUInt32BE(20),16);
 return {width:16,height:16,rgb:zlib.inflateSync(buf.subarray(41,41+buf.readUInt32BE(33))),close(){}};
}
async function main(){
 const app=setup();app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
 const url='http://127.0.0.1:'+app.server.address().port;
 global.document={createElement(){return {getContext:()=>surface(2048,2048)};}};
 global.createImageBitmap=fixtureBitmap;
 try{
  for(const id of app.ids){
   const ctx=surface(640,360),canvas={clientWidth:640,clientHeight:360,getContext:type=>type==='2d'?ctx:null};
   const start=performance.now();
   const renderer=new Renderer(canvas,new AbortController().signal);
   const response=await fetch(url+'/api/accounts/'+id+'/view?bundle=1&radius=16',{headers:{'x-dashboard-request':'1'}});
   assert.equal(response.status,200);assert.equal(response.headers.get('content-encoding'),'gzip');
   const frame=await response.json();
   await renderer.frame(frame);
   const elapsed=performance.now()-start;
   const colors=new Set(new Uint32Array(ctx.data.buffer));
   assert.equal(renderer.assets.previewCount,0);assert.equal(frame.known,34848);
   assert.ok(colors.size>100);assert.ok(renderer.verts.length>1000);
   console.log(frame.edition,Math.round(elapsed)+' ms',colors.size+' colours',renderer.uploaded-2+' PNGs',response.headers.get('content-length')+' compressed bytes');
   if(elapsed>=2000)console.warn('Above two-second local benchmark target.');
   renderer.dispose();
  }
 }finally{app.close();delete global.document;delete global.createImageBitmap;}
}
module.exports={surface,fixtureBitmap};
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1;});
