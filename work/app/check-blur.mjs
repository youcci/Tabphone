// Submit QuartzCore downsample, blur, mask and Home indicator programs compiled from the attached disk.
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import path from 'node:path';

const {outputFiles:[code]}=await build({stdin:{
  resolveDir:fileURLToPath(new URL('.',import.meta.url)),
  contents:"export {materialFunctions} from './metal-material.mjs';export {blurFunctions,alphaFunctions} from './metal-blur.mjs';export {pipeline} from './metal-pipeline.mjs';export {Render} from './metal-render.mjs';export {quartzLibrary} from './quartz-library.mjs';"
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
  const results=await page.evaluate(async()=>{
    const {pipeline,Render,quartzLibrary}=ImageTest;
    const adapter=await navigator.gpu.requestAdapter(),gpu=await adapter.requestDevice();
    const bytes=await quartzLibrary(document.querySelector('#picker').files[0]);
    const wasm=Uint8Array.fromBase64(document.getElementById('metal-wasm').textContent);
    const {instance}=await WebAssembly.instantiate(wasm);
    const results={},objects=new Map(),notes=[];
    const cmd={compiler:instance.exports,gpu,objects,log:s=>notes.push(s)};
    objects.set(1,{kind:'library',size:bytes.length,next:bytes.length,bytes});

    const size=[32,32],format='rgba8unorm';
    const tex=()=>({kind:'texture',mips:1,width:32,height:32,bpp:4,glass:true,format,samples:1,slices:1,
      handle:gpu.createTexture({format,size,usage:GPUTextureUsage.COPY_SRC|GPUTextureUsage.COPY_DST|
        GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.RENDER_ATTACHMENT})});
    const input=tex(),out=tex(),mask=tex();
    objects.set(4,out);
    const raw=gpu.createBuffer({size:1024,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC|GPUBufferUsage.VERTEX});
    objects.set(3,{kind:'buffer',handle:raw,size:1024});
    gpu.queue.writeTexture({texture:input.handle},new Uint32Array(1024).fill(0xff204080),{bytesPerRow:128},size);
    const contents=new Float32Array(256);
    for(const [i,x,y] of [[0,-1,-1],[1,3,-1],[2,-1,3]]){
      contents.set([x,y,0.5,1,0.5,0.5,0,0,1,1,1,1],i*12);
    }
    contents.set([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],64);
    contents.set([1,1,0,0],80);
    gpu.queue.writeBuffer(raw,0,contents);

    const modes=['r','minimal','cr','c','e','re','ce','all'];
    const analytic=['lph','lpf'].flatMap(s=>[
      ...modes.map(m=>'glass_background_sdf_'+m+'_'+s),'glass_foreground_sdf_'+s]);
    for(const [i,fs] of [...ImageTest.blurFunctions,'upsample_frag_lph',...ImageTest.alphaFunctions,...ImageTest.materialFunctions,...analytic,'single_pass_blur_3_lph','single_pass_blur_3_lph'].entries()){
      const single=fs==='single_pass_blur_3_lph',divide=single&&i%2===0;
      const label=divide?fs+' with alpha division':fs;
      const displaced=fs==='displacement_map_lph';
      const sdf=analytic.includes(fs),fp16=fs.endsWith('lph'),foreground=fs.startsWith('glass_foreground');
      const vs=sdf?'sdf_filter_vert_'+fs.slice(-3):i===17||displaced?'variable_blur_vert_lph':i===14?'std_vert1_lph':i===11?'upsample_vert_lph':i<5||i>=12?'downsample_blur_vert_lph':'std_vert1_lph';
      const desc=new Uint8Array(656),v=new DataView(desc.buffer);
      const set=(p,n)=>v.setUint32(p,n,true);
      for(const [p,n] of [[24,1],[32,1],[40,496],[44,vs.length],[48,528],[52,fs.length],
        [80,576],[84,1],[88,592],[92,i>=17&&!single?3:4],[96,1],[100,2],[112,4],[128,70],[160,15],
        [580,48],[584,1],[588,1]])set(p,n);
      for(const [i,fmt,offset] of [[0,31,0],[1,29,16],[2,29,24],[3,31,32]]){
        const p=592+16*i;
        set(p,i);set(p+4,fmt);set(p+8,offset);
      }
      desc.set(new TextEncoder().encode(vs),496);
      desc.set(new TextEncoder().encode(fs),528);

      objects.delete(2);
      await pipeline(cmd,2,desc,1);
      const pipe=objects.get(2);
      if(!pipe){results[label]=notes.at(-1);continue;}
      // All taps see identical color. The EDR scale should halve RGB and
      // preserve alpha. Fill all weights with the reciprocal tap count.
      const taps=[4,6,16,7,13,4,6,8,10,12,14,1][i];
      const half=new DataView(contents.buffer);
      if(single){
        // Four distinct quadrants. Each tap contributes exactly one quarter.
        // Test the guest's optional alpha divide and RGB-only EDR scale.
        for(let j=0;j<3;j++)contents.set([0.5,0.5,0,0],j*12+4);
        contents.fill(0,128);
        contents.set([-0.25,-0.25,0.25,-0.25,-0.25,0.25,0.25,0.25],128);
        half.setFloat16(576,0.25,true);
        half.setFloat16(592,Number(divide),true);
        const colors=[0x80000080,0x80008000,0x80800000,0x80808080];
        gpu.queue.writeTexture({texture:input.handle},
          new Uint32Array(1024).map((_,k)=>colors[(k%32>=16?1:0)+(k>=512?2:0)]),{bytesPerRow:128},size);
      }else if(i<12){
        for(let j=0;j<8;j++)half.setFloat16(512+64+2*j,1/taps,true);
      }else if(i<14){
        // Sample both sides of an alpha edge. The embedded sampler must work
        // without a setFragmentSamplerState call. Map the mask to red.
        for(const [j,x,y] of [[0,0,0],[1,2,0],[2,0,2]])contents.set([x,y],j*12+4);
        gpu.queue.writeTexture({texture:input.handle},
          new Uint32Array(1024).map((_,k)=>k%32<16?0:0xffffffff),{bytesPerRow:128},size);
        contents.fill(0,128,134);
        if(i===12)half.setFloat16(528,0.5,true);
        else half.setFloat16(512,1,true);
        half.setFloat16(520,1,true);
        half.setFloat16(526,1,true);
      }else if(!sdf){
        // Sample on the left border for both downsample filters. A clamp-to-edge
        // substitution would double the expected opacity and RGB values.
        const border=i===15||i===16;
        for(let j=0;j<3;j++)contents.set([border?0:0.5,0.5,0.5,0.5],j*12+4);
        gpu.queue.writeTexture({texture:input.handle},
          new Uint32Array(1024).fill(0xff204080),{bytesPerRow:128},size);
        contents.fill(0,128,144);
        if(i===14)half.setFloat16(520,1,true); // fully opaque red-channel lookup
        if(i===16)contents.set([0,0,1,1],132);
        if(i===17){
          contents.set([1,1,0,0],84);
          contents[135]=1; // fade_add
        }
        if(displaced){
          // Left mask pixels are transparent. On the right, move from the
          // red strip to the middle strip. The clamp avoids the green strip.
          for(const [j,x,y] of [[0,0,0],[1,2,0],[2,0,2]])contents.set([0.125,0.5,x,y],j*12+4);
          contents.set([1,1,0,0],84);
          contents.set([1,0,0,1,0.5,1,0.25,0],128);
          gpu.queue.writeTexture({texture:mask.handle},
            new Uint32Array(1024).map((_,k)=>k%32<16?0:0xff8000ff),{bytesPerRow:128},size);
          gpu.queue.writeTexture({texture:input.handle},
            new Uint32Array(1024).map((_,k)=>k%32<10?0xff0000ff:k%32<21?0xff204080:0xff00ff00),{bytesPerRow:128},size);
        }
      }else{
        // Drive the analytical glass shaders with a centered 20x20 box.
        if(fs===analytic[0])gpu.queue.writeTexture({texture:input.handle},
          new Uint32Array(1024).fill(0xff204080),{bytesPerRow:128},size);
        // Coordinates in attribute 1 are in pixels, attribute 2 is the UV.
        for(const [j,x,y] of [[0,0,1],[1,2,1],[2,0,-1]])
          contents.set([32*x-16,32*y-16,x,y],j*12+4);
        contents.fill(0,128);
        contents.set([10,10,0,0,1,0,0,1],128);
        const g=contents.subarray(140,220);
        g.set([1/32,0,0,1/32,2,0.5,2,0.2,-1,1,3,5,0,0.2,0,0.125,0,0,4,0.25]);
        if(foreground){
          g.fill(0,6);g[8]=1;g[12]=-1;g[13]=1;
        }else{
          for(let j=0;j<3;j++)for(let k=0;k<3;k++)half.setFloat16(640+24*j+k*10,1,true);
          g.set([1,1,1,1,0,2,5,10,0,6,0,1],40);
          for(const j of [56,59,62,65,76,78])g[j]=1;
          g[63]=2;g[68]=4;g[69]=0.5;g[73]=6;
          if(fp16)for(let j=0;j<40;j++)half.setFloat16(720+2*j,g[40+j],true);
          contents.set([0.2,0,1,1],224);
        }
        if(fp16)half.setFloat16(960,1,true);
        else contents[240]=1;
      }
      if(!sdf){
        contents.set([1,0],192);
        half.setFloat16(640,0.5,true);
      }
      gpu.queue.writeBuffer(raw,0,contents);
      gpu.pushErrorScope('validation');
      const encoder=gpu.createCommandEncoder(),scratch=[];
      const pass=new DataView(new ArrayBuffer(240));
      for(const [p,n] of [[0,1],[152,4],[200,2],[204,1]])pass.setUint32(p,n,true);
      const render=new Render(pass,cmd,()=>raw,encoder,scratch,()=>{},()=>{});
      render.pipeline=pipe;
      render.vertex.set(0,[3,0]);render.vertex.set(2,[3,256]);render.vertex.set(3,[3,320]);
      render.vertex.set(5,[3,768]);
      render.fragment.set(1,[3,512]);render.fragment.set(6,[3,640]);render.textures.set(3,input);
      if(sdf){
        render.fragment.set(6,[3,960]);
        if(!foreground)render.fragment.set(9,[3,896]);
      }
      if(i===14||i===17)render.textures.set(4,input);
      if(displaced)render.textures.set(4,mask);
      if(i===17){render.textures.set(9,input);render.fragment.set(5,[3,640]);}
      if(i<12||single)render.samplers.set(0,{kind:'sampler',state:gpu.createSampler(),normalized:true});
      // Exercise an encoder as long as the scientific keypad transition.
      for(let j=0;j<(displaced?192:1);j++)render.draw(0,3,1,0);
      render.end();
      const read=gpu.createBuffer({size:8192,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      encoder.copyTextureToBuffer({texture:out.handle},{buffer:read,bytesPerRow:256},size);
      gpu.queue.submit([encoder.finish()]);
      const error=await gpu.popErrorScope();
      results[label]=error?error.message.slice(0,250):'ok';
      if(!error){
        await read.mapAsync(GPUMapMode.READ);
        const pixels=new Uint32Array(read.getMappedRange());
        // With analytic glass a constant source is masked outside the box.
        for(let y=0;y<32;y++)for(let x=0;x<32;x++){
          const inside=x>=6&&x<26&&y>=6&&y<26;
          const p=pixels[y*64+x],expected=single?(divide?0xff404040:0x80202020):displaced?(x<16?0:0x80081020):sdf?(inside?0xff204080:0):
            i<12||i===17?0xff102040:i===14?0xff808080:i>=15?0x80102040:x<16?0:0xff000080;
          // Coarse or fine derivatives can give a two-pixel fwidth where
          // both components change across a corner. Check premultiplied
          // quarter coverage there as well as the one-pixel case.
          const nearCorner=n=>[5,6,25,26].includes(n);
          if(sdf&&nearCorner(x)&&nearCorner(y)&&p===(inside?0xbf183060:0x40081020))continue;
          if(p!==expected)results[label]='color '+p.toString(16)+' at '+x+','+y;
        }
        read.unmap();
      }
      await gpu.queue.onSubmittedWorkDone();
      for(const b of scratch)b.destroy();
      read.destroy();
    }
    gpu.destroy();
    return results;
  });
  assert.deepEqual(errors,[]);
  console.log(results);
  assert.equal(Object.values(results).filter(v=>v==='ok').length,39);
}finally{await browser.close();}
