// Browser-side VectorKit draws using libraries on the attached disk.
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import path from 'node:path';

const {outputFiles:[code]}=await build({stdin:{
  resolveDir:fileURLToPath(new URL('.',import.meta.url)),
  contents:"export {pipeline} from './metal-pipeline.mjs';export {Render} from './metal-render.mjs';export {vectorLibrary,alloyLibrary} from './quartz-library.mjs';export {priorSamples,snapshotSamples} from './metal-siri.mjs';"
},bundle:true,format:'iife',globalName:'ImageTest',write:false});
const browser=await chromium.launch({channel:process.env.CHROME?undefined:'chromium',chromiumSandbox:true,
  executablePath:process.env.CHROME||undefined});
try{
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  const compiler=process.argv[3]||new URL('../metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm',import.meta.url);
  await page.route('**/*',route=>{
    if(route.request().url()==='http://localhost/')return route.fulfill({contentType:'text/html',body:'<input type="file" id="picker">'});
    errors.push('Unexpected request');return route.abort();
  });
  await page.goto('http://localhost/');
  await page.addScriptTag({content:code.text});
  await page.setInputFiles('#picker',path.resolve(process.argv[2]));
  const results=await page.evaluate(async binary=>{
    const {pipeline,Render,vectorLibrary,alloyLibrary}=ImageTest;
    const adapter=await navigator.gpu.requestAdapter();
    const clamp=adapter.features.has('depth-clip-control');
    const gpu=await adapter.requestDevice({requiredFeatures:clamp?['depth-clip-control']:[]});
    const file=document.querySelector('#picker').files[0];
    const vector=await vectorLibrary(file),alloy=await alloyLibrary(file);
    const wasm=Uint8Array.fromBase64(binary);
    const {instance}=await WebAssembly.instantiate(wasm);
    const results={},objects=new Map(),notes=[];
    const cmd={compiler:instance.exports,gpu,objects,log:s=>notes.push(s)};

    for(const [id,bytes] of [[1,vector],[6,alloy]]){
      objects.set(id,{kind:'library',size:bytes.length,next:bytes.length,bytes});
    }
    const size=[32,32],format='rgba8unorm';
    const tex=()=>({kind:'texture',mips:1,width:32,height:32,bpp:4,glass:true,format,samples:1,slices:1,
      handle:gpu.createTexture({format,size,usage:GPUTextureUsage.COPY_SRC|GPUTextureUsage.COPY_DST|
        GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.RENDER_ATTACHMENT})});
    const input=tex(),out=tex();
    // Terrain and glow use the previous MSAA color at the same pixel.
    // Resolve a clipped snapshot and check both sides of the tile edge.
    {
      gpu.pushErrorScope('validation');
      const encoder=gpu.createCommandEncoder();
      const handle=gpu.createTexture({size,format,sampleCount:4,
        usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
      const render={cmd,encoder,target:{...out,handle,samples:4},reserve(){},scratch:[]};
      encoder.beginRenderPass({colorAttachments:[{view:handle.createView(),loadOp:'clear',
        clearValue:[0,1,0,1],storeOp:'store'}]}).end();
      const prior=ImageTest.priorSamples(render);
      ImageTest.snapshotSamples(render,[1,0,1,1]);
      encoder.beginRenderPass({colorAttachments:[{view:prior,loadOp:'load',storeOp:'discard',
        resolveTarget:out.handle.createView()}]}).end();
      const read=gpu.createBuffer({size:256,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      encoder.copyTextureToBuffer({texture:out.handle},{buffer:read},[3,1]);
      gpu.queue.submit([encoder.finish()]);
      const err=await gpu.popErrorScope();
      if(err)throw Error(err.message);
      await read.mapAsync(GPUMapMode.READ);
      const [left,tile,right]=new Uint32Array(read.getMappedRange());
      results.TileMSAA=left===0&&tile===0xff00ff00&&right===0?'ok':'wrong tile bounds';
      read.unmap();read.destroy();handle.destroy();render.prior.destroy();
    }
    objects.set(4,out);
    for(const id of [3,7])objects.set(id,{kind:'buffer',size:4096,handle:gpu.createBuffer({
      size:4096,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC|GPUBufferUsage.VERTEX})});
    const get=id=>objects.get(id).handle;
    gpu.queue.writeTexture({texture:input.handle},new Uint32Array(1024).fill(0xff204080),{bytesPerRow:128},size);
    // Exercise the stage pairs and function constants used by the 2D map.
    // All AIR comes from the attached disk. Descriptors are synthetic.
    const road=[[19,0],[22,4],[22,8],[28,12]],icon=[[30,0],[19,16],[9,20],[13,24]];
    const glyph=[[30,0],[19,12],[25,16],[9,20],[9,24],[13,28],[25,32],[25,36]];
    for(const [name,stride,attrs,vc,fc] of [
      ['PolygonFill',16,[[31,0]],{1:0},{}],
      ['PolygonAnimatableFill',8,[[21,0]],{1:0},{}],
      ['PolygonAnimatableStroke',20,[[21,0],[24,8],[28,16]],{1:0},{}],
      ['PolygonStroke',20,[[21,0],[24,8],[28,16]],{1:0},{}],
      ['SolidRibbon',16,road,{1:0,2:0,3:1,4:0,5:0},{3:1,4:0,5:0,6:0,10:0,13:0}],
      ['PatternedRibbon',20,[...road,[28,16]],{1:0,2:0,5:0},{0:1,5:0,6:0,11:0}],
      ['Icon',28,icon,{0:0,2:1,4:1},{}],
      ['Icon::shadow',28,icon,{0:1,2:1,4:0},{}],
      ['GlyphWithNormalHalo',40,glyph,{0:1,2:1,4:0,5:0},{5:0,6:1}],
      ['GlyphWithNormalHalo',40,glyph,{0:0,2:1,4:1,5:0},{5:0,6:0}],
      ['HillshadeFillMask',8,[[21,0]],{1:0},{0:0}],
      ['Hillshade',16,[[29,0],[29,8]],{1:0},{0:1}],
      ['GlowAlpha',8,[[19,0],[12,4]],{1:0},{0:1}],
      ['Glow',8,[[19,0],[12,4]],{1:0},{}],
      ['Line',16,road,{},{}]
    ]){
      const base=name.includes('::')?name:name+'::'+name[0].toLowerCase()+name.slice(1);
      const desc=new Uint8Array(1664),v=new DataView(desc.buffer);
      const set=(p,n)=>v.setUint32(p,n,true);
      for(const [p,n] of [[24,1],[32,1],[80,624],[84,1],[88,640],[92,attrs.length],[96,4],[100,1],
        [112,4],[128,70],[160,15],[628,stride],[632,1],[636,1]])set(p,n);
      for(const [p,at,stage] of [[40,496,'vertex'],[48,560,'fragment']]){
        const bytes=new TextEncoder().encode(base+'_'+stage);
        set(p,at);set(p+4,bytes.length);desc.set(bytes,at);
      }
      attrs.forEach(([fmt,offset],i)=>{set(640+16*i,i);set(644+16*i,fmt);set(648+16*i,offset);});
      for(const [p,at,flags] of [[64,800,vc],[72,1200,fc]]){
        set(p,at);set(p+4,Object.keys(flags).length);
        Object.entries(flags).forEach(([f,value],i)=>{
          set(at+40*i,Number(f));set(at+40*i+4,53);set(at+40*i+8,value);
        });
      }
      objects.delete(2);
      await pipeline(cmd,2,desc,1);
      const pipe=objects.get(2);
      results[base+' '+JSON.stringify(vc)]=pipe?.vector?'ok':notes.at(-1);
    }
    const cases=[['Clear','clear'],['Grid','grid',0],['Grid','grid',1],['ImageCopy','imageCopy'],['Clear','clear','Clip'],
      ['PolygonSolidFill','polygonSolidFill']];
    if(clamp)cases.push(['Clear','clear','Clamp']);
    for(const [name,base,constant] of cases){
      const vs=name+'::'+base+'_vertex',fs=name+'::'+base+'_fragment';
      const key=name+(constant??''),clear=name==='Clear',grid=name==='Grid',image=name==='ImageCopy';
      const solid=name==='PolygonSolidFill';
      const lib=clear?6:1,desc=new Uint8Array(688),v=new DataView(desc.buffer);
      const set=(p,n)=>v.setUint32(p,n,true);
      for(const [p,n] of [[24,lib],[32,lib],[40,496],[44,vs.length],[48,528],[52,fs.length],
        [80,560],[84,1],[88,576],[92,image?2:1],[96,1],[100,1],[112,4],[128,70],[160,15],
        [564,clear?8:16],[568,1],[572,1],[580,grid?31:29]])set(p,n);
      if(image){set(592,1);set(596,29);set(600,8);}
      if(grid||solid){set(64,608);set(68,1);set(608,1);set(612,53);set(616,constant??0);}
      if(solid){set(48,624);set(580,31);}
      desc.set(new TextEncoder().encode(vs),496);
      desc.set(new TextEncoder().encode(fs),solid?624:528);
      objects.delete(2);
      await pipeline(cmd,2,desc,1);
      const pipe=objects.get(2);
      if(!pipe){results[key]=notes.at(-1);continue;}
      gpu.pushErrorScope('validation');
      const data=new Float32Array(1024).fill(1);
      data.set(clear?[-1,-1,3,-1,-1,3]:image?[0,0,0,0,2,0,2,0,0,2,0,2]:[-1,-1,0,1,3,-1,0,1,-1,3,0,1]);
      data.set([1,0,1,1,clear&&constant?1.5:0.5],64);
      if(solid){
        data.set([-1,-1,.75,1,3,-1,.75,1,-1,3,.75,1]);
        data.set([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],96);
        data.set([0,0,1,1],132);
      }
      gpu.queue.writeBuffer(get(3),0,data);
      gpu.queue.writeBuffer(get(7),0,new Uint32Array([3,4,0,0,9,10]));
      const encoder=gpu.createCommandEncoder(),scratch=[];
      // A hidden draw must reset its result. A visible draw at a separate
      // offset must set it, including after another hidden draw accumulates.
      for(const accumulate of [0,1]){
        const pass=new DataView(new ArrayBuffer(256));
        for(const [p,n] of [[0,1],[4,16],[152,4],[200,accumulate?1:2],[204,1],[240,7],[248,accumulate]])pass.setUint32(p,n,true);
        const render=new Render(pass,cmd,get,encoder,scratch,()=>{},()=>{});
        for(let i=0;i<5;i++){render.vertex.set(i,[3,256]);render.fragment.set(i,[3,256]);}
        render.vertex.set(0,[3,0]);
        if(solid){render.vertex.set(1,[3,384]);render.vertex.set(3,[3,512]);}
        render.textures.set(0,input);render.samplers.set(0,{kind:'sampler',state:gpu.createSampler(),normalized:true});
        render.pipeline=pipe;
        render.op(4170,new DataView(new BigUint64Array(accumulate?[0n]:[1n,0n]).buffer));
        render.op(4125,new DataView(new BigUint64Array([constant==='Clamp'?1n:0n]).buffer));
        for(const offset of [0,8]){
          render.op(4132,new DataView(new BigUint64Array([1n,BigInt(offset)]).buffer));
          render.scissor=offset&&!accumulate?[0,0,32,32]:[0,0,0,0];
          render.draw(0,3,1,0);
        }
        render.end();
      }
      const read=gpu.createBuffer({size:256,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      encoder.copyTextureToBuffer({texture:out.handle},{buffer:read},[1,1]);
      encoder.copyBufferToBuffer(get(7),0,read,8,24);
      gpu.queue.submit([encoder.finish()]);
      const error=await gpu.popErrorScope();
      results[key]=error?error.message.slice(0,250):'ok';
      if(!error&&!grid){
        await read.mapAsync(GPUMapMode.READ);
        const [pixel,,lo,hi,visible,upper,a,b]=new Uint32Array(read.getMappedRange());
        read.unmap();
        const clipped=constant==='Clip';
        if(pixel!==(clipped?0:image?0xff204080:0xffff00ff))results[key]='wrong color '+pixel.toString(16);
        if(lo||hi||visible!==(clipped?0:1)||upper||a!==9||b!==10)results[key]='visibility '+[lo,hi,visible,upper,a,b];
      }
      await gpu.queue.onSubmittedWorkDone();
      for(const b of scratch)b.destroy();
      read.destroy();
    }
    gpu.destroy();
    return results;
  },readFileSync(compiler).toString('base64'));
  assert.deepEqual(errors,[]);
  console.log(results);
  assert.ok(results.ClearClip&&results.Grid0&&results.Grid1&&results.Clear&&results.ImageCopy);
  assert.ok(Object.values(results).every(v=>v==='ok'));
}finally{await browser.close();}
