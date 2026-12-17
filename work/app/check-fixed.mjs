// Submit QuartzCore fixed-function variants compiled from the attached disk.
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import path from 'node:path';

const {outputFiles:[code]}=await build({stdin:{
  resolveDir:fileURLToPath(new URL('.',import.meta.url)),
  contents:"export {pipeline,sampler} from './metal-pipeline.mjs';export {Render} from './metal-render.mjs';export {quartzLibrary} from './quartz-library.mjs';"
},bundle:true,format:'iife',globalName:'ImageTest',write:false});
const browser=await chromium.launch({channel:process.env.CHROME?undefined:'chromium',chromiumSandbox:true,
  executablePath:process.env.CHROME||undefined});
try{
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  page.on('request',req=>{if(/^https?:/.test(req.url()))errors.push('Unexpected request');});
  await page.goto(new URL('../Tabphone.html',import.meta.url).href);
  await page.addScriptTag({content:code.text});
  await page.evaluate(()=>{document.querySelector('#picker').onchange=null;});
  await page.setInputFiles('#picker',path.resolve(process.argv[2]));
  const compiler=process.env.METAL_COMPILER?readFileSync(process.env.METAL_COMPILER).toString('base64'):null;
  const results=await page.evaluate(async compiler=>{
    const {pipeline,sampler,Render,quartzLibrary}=ImageTest;
    const adapter=await navigator.gpu.requestAdapter(),gpu=await adapter.requestDevice();
    const bytes=await quartzLibrary(document.querySelector('#picker').files[0]);
    const wasm=Uint8Array.fromBase64(compiler||document.getElementById('metal-wasm').textContent);
    const {instance}=await WebAssembly.instantiate(wasm);
    const results={},objects=new Map(),notes=[];
    const cmd={compiler:instance.exports,gpu,objects,log:s=>notes.push(s)};
    objects.set(1,{kind:'library',size:bytes.length,next:bytes.length,bytes});

    const size=[32,32],format='rgba8unorm';
    const tex=()=>({kind:'texture',mips:1,width:32,height:32,bpp:4,glass:true,format,samples:1,slices:1,
      handle:gpu.createTexture({format,size,usage:GPUTextureUsage.COPY_SRC|GPUTextureUsage.COPY_DST|
        GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.RENDER_ATTACHMENT})});
    const input=tex(),out=tex();
    objects.set(4,out);
    const raw=gpu.createBuffer({size:1024+131072,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC|GPUBufferUsage.VERTEX});
    objects.set(3,{kind:'buffer',handle:raw,size:raw.size});
    // The first table is identity. The second returns 0.5 for every channel.
    gpu.queue.writeBuffer(raw,1024,Uint16Array.from({length:65536},(_,i)=>i<32768?i<<1:0x3800));
    gpu.queue.writeTexture({texture:input.handle},new Uint32Array(1024).fill(0xff204080),{bytesPerRow:128},size);
    const contents=new Float32Array(256);
    for(const [i,x,y] of [[0,-1,-1],[1,3,-1],[2,-1,3]]){
      contents.set([x,y,0.5,1,0.5,0.5,0,0,1,1,1,1],i*12);
    }
    contents.set([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],64);
    contents.set([1,1,0,0],80);
    gpu.queue.writeBuffer(raw,0,contents);
    const vs='fixed_vert_lph_spc',fs='fixed_frag_lph_cph';
    // Distinct specializations from the display service during unlock,
    // Home and an app transition. Constants are Metal slot/value pairs.
    const transition=[
      ['noiseBlend',{8:1,21:1,29:50,35:1,36:32}],
      ['noiseOverlay',{8:1,21:1,29:43,35:1,36:32}],
      ['shape',{5:2,39:1,47:46}],
      ['auxiliary',{16:1,28:61,29:43,35:1}],
      ['maskWrite',{34:1,39:1,47:46}],
      ['maskRead',{15:0,28:68,29:43,35:1,55:2}],
      ['dualCoordinates',{28:5,32:2,52:1,54:1,56:2}],
      ['dualSampler',{16:1,28:5,32:2,47:1,48:35,52:1,54:1}],
      ['point',{3:1,5:2,7:0,15:0,28:13,32:0,51:0,53:0}],
      ['clampedUV',{47:38,49:5}],
      ['gammaLUT',{8:1,10:1,21:1,23:1,36:32,57:3,59:721154}],
      ['gammaRGB',{10:1,43:1}],
      ['coverageFlag',{5:2,28:66,39:1}],
      ['maxChannel',{29:61,35:1}],
      ['angularUV',{49:2}],
      // Two packed transfer programs with one and two conditional arms.
      ['gammaPiecewise',{8:1,10:1,21:1,23:1,36:32,57:3,59:0x030102}],
      ['gammaOffset',{8:1,10:1,21:1,23:1,36:32,57:3,59:0x040102}]
    ];
    const borders={
      zeroCorner:[4,4,0,0,0,0x40081020],
      zeroEdge:[4,0,0,0,0,0x80102040],
      zeroOutside:[4,4,0,-0.5,0.5,0],
      whiteBorder:[5,5,2,-0.5,0.5,0xffffffff],
      mirrorOnce:[1,0,0,-0.5,0.5,0xff204080]
    };
    for(const [key,uv,bias,texture,mode,extra] of [
      ['solid',0,0,0,0],['biasOnly',0,1,0,0],['textureDeclared',0,0,1,0],
      ['uvOnly',1,0,0,0],['transparent',0,1,0,1],['sampled',1,1,1,2],['perspective',1,1,1,2,{46:1}],
      ...Object.keys(borders).map(name=>[name,1,1,1,2]),
      ['wakeEdge',1,0,0,3],...transition.map(([name,args])=>[name,1,1,1,4,args])]){
      if(mode===3){
        // The wake specialization draws a smooth shape from interpolated
        // coordinates. Its uniform vector starts at a nonzero guest offset.
        for(const [i,x,y] of [[0,-1,-1],[1,3,-1],[2,-1,3]])contents.set([x,y],i*12+4);
        contents.set([1.3,1.3,0,0],80);
        contents.set([1,1,0,0],144);
        gpu.queue.writeBuffer(raw,0,contents);
      }
      const desc=new Uint8Array(3240),v=new DataView(desc.buffer);
      const set=(p,n)=>v.setUint32(p,n,true);
      for(const [p,n] of [[24,1],[32,1],[40,496],[44,vs.length],[48,528],[52,fs.length],
        [64,640],[68,5],[72,840],[76,60],[80,560],[84,1],[88,576],[92,4],
        [96,1],[100,1],[112,4],[128,70],[160,15],[564,48],[568,1],[572,1]])set(p,n);
      for(const [i,fmt,offset] of [[0,31,0],[1,29,16],[2,29,24],[3,31,32]]){
        const p=576+16*i;
        set(p,i);set(p+4,fmt);set(p+8,offset);
      }
      desc.set(new TextEncoder().encode(vs),496);
      desc.set(new TextEncoder().encode(fs),528);
      // A function mask may enable an argument that the specialized
      // shader never reads. Deliberately leave all such inputs unbound.
      const args={4:1,5:3,7:bias,15:texture,28:Number(mode>0),29:63,32:Number(mode===2),51:Number(mode===2),53:uv};
      if(mode===3)Object.assign(args,{5:2,28:3,32:1,47:11});
      if(mode===4)Object.assign(args,{32:1,51:1});
      Object.assign(args,extra);
      if(key==='maskWrite'){
        set(100,2);set(160,0);set(168,115);set(200,15);
      }
      if(key==='point'){
        set(92,2);set(564,16);
        set(580,29);set(592,3);set(596,27);set(600,8);
      }
      const constant=(offset,i)=>{
        const type=[0,4,46,63,64].includes(i)||i>=7&&i<=27||i>=37&&i<=43?53:
          i===59||i===60?52:i===61||i===62?50:49;
        set(offset,i);set(offset+4,type);set(offset+8,args[i]??0);
      };
      [0,3,46,53,54].forEach((id,i)=>constant(640+40*i,id));
      let at=840;
      for(let i=0;i<67;i++)if(![1,2,6,30,33,44,45].includes(i)){constant(at,i);at+=40;}
      objects.delete(2);
      await pipeline(cmd,2,desc,1);
      const pipe=objects.get(2);
      if(!pipe){results[key]=notes.at(-1);continue;}
      // Reusing a program must preserve per-object state. An equal
      // function pair with a different layout needs its own GPU pipeline.
      await pipeline(cmd,12,desc.slice(),2);
      const reused=objects.get(12);
      if(reused?.pipeline!==pipe.pipeline||reused.variants===pipe.variants)
        throw Error('incorrect pipeline reuse for '+key);
      objects.delete(12);
      if(key==='sampled'){
        const changed=desc.slice();
        new DataView(changed.buffer).setUint32(564,64,true);
        await pipeline(cmd,12,changed,3);
        const alternate=objects.get(12);
        if(!alternate||alternate.pipeline===pipe.pipeline)throw Error('vertex stride cache collision');
        objects.delete(12);
      }
      const transfer=key==='gammaPiecewise'||key==='gammaOffset';
      if(mode===4){
        if(transfer&&(pipe.colorBytes!==(key==='gammaPiecewise'?136:144)||pipe.gamma||!pipe.noise))
          throw Error('piecewise color bindings');
        if(key==='gammaLUT'&&(!pipe.gamma||pipe.colorBytes!==88))throw Error('gamma bindings');
        if(key==='gammaRGB'&&!pipe.gamma)throw Error('RGB gamma table absent');
        if(key==='maskWrite'&&pipe.slot!==1)throw Error('mask attachment');
        if(key==='dualSampler'&&(!pipe.dualUV||!pipe.aux))throw Error('dual sampler');
        if(key!=='gammaRGB'&&!transfer){
          results[key]='ok';
          continue;
        }
      }
      gpu.pushErrorScope('validation');
      const encoder=gpu.createCommandEncoder(),scratch=[];
      const pass=new DataView(new ArrayBuffer(240));
      for(const [p,n] of [[0,1],[152,4],[200,2],[204,1]])pass.setUint32(p,n,true);
      pass.setFloat64(192,1,true);
      const render=new Render(pass,cmd,()=>raw,encoder,scratch,()=>{},()=>{});
      render.pipeline=pipe;
      render.vertex.set(0,[3,0]);render.vertex.set(2,[3,256]);
      if(uv)render.vertex.set(3,[3,320]);
      if(mode===3){
        if(pipe.fixedBytes!==16||pipe.sampled||pipe.lodBias)throw Error('wrong shape resources');
        render.fragment.set(1,[3,576]);
      }
      if(mode===2||key==='gammaRGB'||transfer){
        render.fragment.set(2,[3,512]);render.textures.set(3,input);
        if(borders[key]){
          const [s,t,border,x,y]=borders[key];
          for(let i=0;i<3;i++)contents.set([x,y],i*12+4);
          gpu.queue.writeBuffer(raw,0,contents);
          const state=new DataView(new ArrayBuffer(80));
          for(const [p,n] of [[24,1],[28,1],[36,s],[40,t],[48,border],[56,1],[68,1]])state.setUint32(p,n,true);
          sampler(cmd,5,state,1);
          render.samplers.set(0,objects.get(5));
        }else render.samplers.set(0,{kind:'sampler',state:gpu.createSampler(),normalized:true});
      }
      if(transfer){
        // Identity power and matrix, followed by max(channel - 3/8, 0).
        // The second program adds 1/4 to both arms. Only red clears
        // the threshold. Neither program should adjust alpha.
        const data=new DataView(contents.buffer);
        const row=(i,values)=>values.forEach((v,j)=>data.setFloat16(576+i*8+j*2,v,true));
        contents.fill(0,128);
        row(0,[1,1,1,1]);
        row(7,[1,0,0,0]);row(8,[0,1,0,0]);row(9,[0,0,1,0]);
        row(14,[1,1,1,1]);row(15,[1,1,1,1]);
        row(16,[-.375,-.375,-.375,-.375]);row(17,[.25,.25,.25,.25]);
        gpu.queue.writeBuffer(raw,0,contents);
        render.fragment.set(4,[3,576]);render.fragment.set(5,[3,560]);
        render.textures.set(9,input);
      }
      if(key==='gammaRGB'){
        const uniforms=new DataView(contents.buffer);
        uniforms.setFloat16(576+144,1,true);
        uniforms.setUint8(576+153,1);
        gpu.queue.writeBuffer(raw,0,contents);
        render.fragment.set(1,[3,576]);render.fragment.set(7,[3,1024]);
        render.draw(0,3,1,0);
      }
      render.draw(0,3,1,0);render.end();
      if(key==='gammaRGB'&&scratch.gammaTables.size!==1)throw Error('gamma table reuse');
      const read=gpu.createBuffer({size:8192,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      encoder.copyTextureToBuffer({texture:out.handle},{buffer:read,bytesPerRow:256},size);
      gpu.queue.submit([encoder.finish()]);
      const error=await gpu.popErrorScope();
      results[key]=error?error.message.slice(0,250):'ok';
      if(!error){
        await read.mapAsync(GPUMapMode.READ);
        const pixels=new Uint32Array(read.getMappedRange()),pixel=pixels[0];
        if(mode===3){
          const center=pixels[16*64+16],edge=pixels.subarray(16*64,16*64+32);
          if(pixel!==0||center!==0xffffffff||!edge.some(p=>(p>>>24)>0&&(p>>>24)<255))
            results[key]='edge '+[pixel,center,...edge].map(p=>p.toString(16)).join(' ');
        }else if(transfer){
          const expected=key==='gammaPiecewise'?0xff000020:0xff404060;
          for(let y=0;y<32;y++)for(let x=0;x<32;x++){
            const px=pixels[y*64+x];
            if(px!==expected)results[key]='wrong transfer '+px.toString(16);
          }
        }else if(pixel!==(borders[key]?.[5]??[0xffffffff,0,0xff204080,0,0xff808080][mode]))results[key]='wrong color '+pixel.toString(16);
        read.unmap();
      }
      await gpu.queue.onSubmittedWorkDone();
      for(const b of scratch)b.destroy();
      read.destroy();
    }
    gpu.destroy();
    return results;
  },compiler);
  assert.deepEqual(errors,[]);
  console.log(results);
  assert.equal(Object.values(results).filter(v=>v==='ok').length,30);
}finally{await browser.close();}
