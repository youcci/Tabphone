// SPDX-License-Identifier: AGPL-3.0-only
// Test-only. Read the OS library through the existing immutable file reader.
// No library, WGSL or image data is included in the exported website.
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import {readFileSync,statSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {adapter} from '../adapter.mjs';
process.env.LAB_RENDERBOX='1';
process.env.LAB_RB_AIR='1';
process.chdir(fileURLToPath(new URL('..',import.meta.url)));
const disk=resolve(process.argv[2]||'../inputs/data.img');
const traceFiles=process.argv.slice(3);
if(traceFiles.length)process.env.LAB_RB_TRACE='1';
const stamp=()=>[statSync(disk).mtimeMs,statSync(disk).size];
const before=stamp();
const {outputFiles:[code]}=await build({stdin:{resolveDir:process.cwd(),
  contents:"export {primitiveTests} from './renderbox/primitive-tests.mjs';export {pipeline,sampler,texture,heapTextureSize} from '../app/metal-pipeline.mjs';export {Render} from '../app/metal-render.mjs';export {library} from '../app/quartz-library.mjs';"},
  bundle:true,format:'iife',globalName:'Probe',write:false,plugins:[{name:'renderbox',setup(build){
    adapter.setup(build);
    build.onLoad({filter:/quartz-library\.mjs$/},({path})=>({contents:readFileSync(path,'utf8')+'\nexport {library};',loader:'js'}));
  }}]});
const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{
  const page=await browser.newPage();
  const errors=[];
  // The trace adapter serializes equivalent states in a stable field order.
  // Count only the first descriptor between the positive case markers.
  // Fault-injection cases and retries must never count as coverage.
  const tested=new Set();
  let insideCase=false;
  let record;
  if(traceFiles.length)page.on('console',message=>{
    const text=message.text();
    if(text==='RBCASE begin'){
      if(insideCase)errors.push('Missing RenderBox case end');
      insideCase=true;
      record=undefined;
    }else if(text==='RBCASE end'){
      if(!insideCase||!record)errors.push('Missing RenderBox trace');
      else tested.add(record);
      insideCase=false;
    }else if(insideCase&&text.startsWith('RBTRACE ')){
      if(record)errors.push('Multiple traces in a positive case');
      record=text;
    }
  });
  page.on('pageerror',err=>errors.push(err.message));
  page.on('request',req=>{if(/^https?:/.test(req.url()))errors.push('unexpected request');});
  await page.goto(new URL('./check.mjs',import.meta.url).href);
  await page.setContent('<input type=file>');
  await page.addScriptTag({content:code.text});
  await page.setInputFiles('input',disk);
  const result=await page.evaluate(async ({encoded,compare})=>{
    const {pipeline,sampler,texture,heapTextureSize,Render,library}=Probe;
    const adapter=await navigator.gpu.requestAdapter();
    if(!adapter||adapter.info?.isFallbackAdapter)throw Error('Hardware WebGPU required');
    const gpu=await adapter.requestDevice({requiredFeatures:['float32-blendable','depth32float-stencil8','float32-filterable','shader-f16']});
    const uncaught=[];
    gpu.onuncapturederror=e=>uncaught.push(e.error.message);
    const bytes=await library(document.querySelector('input').files[0],
      ['root','System','Library','PrivateFrameworks','RenderBox.framework','default.metallib']);
    const {instance}=await WebAssembly.instantiate(Uint8Array.fromBase64(encoded));
    const notes=[],objects=new Map(),cmd={gpu,compiler:instance.exports,objects,log:s=>notes.push(s)};
    objects.set(1,{kind:'library',size:bytes.length,next:bytes.length,bytes});
    const icon=await library(document.querySelector('input').files[0],
      ['root','System','Library','PrivateFrameworks','IconRendering.framework','default.metallib']);
    const privateLib={kind:'library',size:icon.length,next:icon.length,bytes:icon};
    objects.set(120,privateLib);
    const words=(v,at,values)=>values.forEach((value,i)=>v.setUint32(at+i*4,value,true));
    const samp=new DataView(new ArrayBuffer(80));
    words(samp,56,[1,0,0,3]);
    sampler(cmd,21,samp,0);
    if(!objects.get(21)?.normalized)throw Error('single-level average');
    const cubicSampler=new DataView(samp.buffer.slice(0));words(cubicSampler,24,[2,2]);
    sampler(cmd,122,cubicSampler,1);
    if(!objects.get(122)?.cubicState)throw Error('missing cubic sampler');
    let restricted=false;
    try{void objects.get(122).state;}catch{restricted=true;}
    if(!restricted)throw Error('unhandled cubic sampler could fall through to linear');
    for(const [offset,value] of [[24,1],[28,1],[32,1],[36,2],[40,1],[44,1],[48,1],[56,4],[68,1]]){
      const bad=new DataView(cubicSampler.buffer.slice(0));words(bad,offset,[value]);
      let rejected=false;
      try{sampler(cmd,123,bad,0);}catch{rejected=true;}
      if(!rejected||objects.has(123))throw Error('unsafe cubic sampler '+offset);
    }
    for(const [offset,value] of [[32,1],[24,1],[68,9],[72,1],[76,1],[52,2]]){
      const bad=new DataView(samp.buffer.slice(0));words(bad,offset,[value]);
      let rejected=false;
      try{sampler(cmd,22,bad,0);}catch{rejected=true;}
      if(!rejected||objects.has(22))throw Error('unsafe sampler '+offset);
    }
    const variants=new Map();
    let rejectedDescriptors=0;
    async function make(label,vs,fs,slot,selector,format,symbol){
      const desc=new Uint8Array(symbol?744:620),v=new DataView(desc.buffer);
      if(symbol){
        words(v,456,[624,1]);
        words(v,624,[120,0,680,symbol.length,0,0,1,0,0,0,712,9]);
        desc.set(new TextEncoder().encode(symbol),680);
        desc.set(new TextEncoder().encode('custom_fn'),712);
      }
      words(v,24,[1,0,1,0,496,vs.length,528,fs.length]);
      for(const [offset,name] of [[496,vs],[528,fs]])desc.set(new TextEncoder().encode(name),offset);
      words(v,slot===1||slot===7?64:72,[568,1]);
      words(v,568,[0,36,...selector]);
      words(v,96,[1,3,260,260,4]);
      words(v,128,[format,0,1,0,0,1,0,0,slot?0:fs==='filter_blur_fragment'&&format===65?8:15]);
      words(v,168,slot===7?[105,1,1,1,4,1,1,4,4]:[105,slot?1:0,1,slot===1?1:0,0,1,slot===1?1:0,0,slot===2?12:slot?4:0]);
      words(v,208,[format===65||format===25?115:format,0,1,0,0,1,0,0,0]);
      if(slot===6){
        words(v,32,[0,0]);
        words(v,48,[513,0]);
        words(v,64,[568,1,0,0]);
        words(v,168,[105,0,1,0,0,1,0,0,0]);
      }
      if(fs==='spill_fragment'){
        words(v,240,[15]);
        if(format===80||selector[1]===131072)words(v,128,[format,1,1,5,0,1,5,0,15]);
      }
      if(fs==='plane_image_stretch_fragment')words(v,128,[format,1,1,5,0,1,5,0,15]);
      if(vs==='primitive_image_vertex'){
        words(v,64,[568,1]);
        if(slot===3){
          const modulate=selector[1]===1310720;
          words(v,168,[105,1,modulate?6:1,0,0,modulate?8:1,0,0,8]);
        }else if(![76546119,68157511].includes(selector[0]))words(v,128,format===10?[10,1,1,3,0,0,0,0,15]:[format,1,1,5,0,1,5,0,15]);
        words(v,208,[format===10?80:format===90?115:format,0,1,0,0,1,0,0,0]);
        if(selector[1]===1048576)words(v,128,[format,1,1,1,3,1,1,3,15]);
      }
      if(slot===5){
        words(v,128,[format,0,1,0,0,1,0,0,0]);
        words(v,168,[105,0,1,0,0,1,0,0,0]);
        words(v,208,[format,1,1,5,0,1,5,0,15]);
        if(selector[1]===32768)words(v,208,[format,0,1,0,0,1,0,0,15]);
      }
      if([133,58720390,1125].includes(selector[0]))words(v,128,[format,1,1,5,0,1,5,0,15]);
      if(slot===4)words(v,168,selector[1]===1310720?[105,1,6,0,0,8,0,0,8]:[105,1,1,0,0,1,0,0,8]);
      if(fs==='accumulator_color_fragment'){
        if(selector[1]===163840){
          words(v,128,[format,0,1,0,0,1,0,0,0]);
          words(v,208,[format,1,1,5,0,1,5,0,15]);
        }else if(selector[1]===2818048){
          words(v,128,[115,0,1,0,0,1,0,0,15]);
        }else words(v,128,[115,1,1,5,0,1,5,0,15]);
        words(v,168,[105,0,1,0,0,1,0,0,4]);
      }
      if(compare)console.log('RBCASE begin');
      await pipeline(cmd,label,desc,1);
      if(compare)console.log('RBCASE end');
      const pipe=objects.get(label);
      if(!pipe)throw Error(notes.at(-1));
      if(!variants.has(fs))variants.set(fs,[]);
      variants.get(fs).push({selector,format,symbol});
      for(const i of [452,460,568,572,576,580,584,588,...symbol?[457,624,644,648,652,660,680,712]:[],
        ...fs==='spill_fragment'?[100,132,140,160,168,200,208,212,240]:[],
        ...slot===6?[49,52,76,100,104,108,128,160,168,200,208,240]:[]]){
        const bad=desc.slice();bad[i]^=1;
        await pipeline(cmd,20,bad,2);
        if(objects.has(20)||!notes.at(-1).includes('Pipeline rejected'))throw Error('unknown state accepted');
        rejectedDescriptors++;
      }
      if(symbol){
        // Reusing an ID must not re-use the old link even on a stage cache hit.
        for(const other of [objects.get(1),{...privateLib,next:0},
            {kind:'library',bytes:icon.slice(0,40),next:40,size:40}]){
          objects.set(120,other);
          await pipeline(cmd,20,desc,3);
          if(objects.has(20)||!notes.at(-1).includes('Pipeline rejected'))throw Error('wrong linked library');
          rejectedDescriptors++;
        }
        objects.set(120,privateLib);
        await pipeline(cmd,121,desc,4);
        if(!objects.delete(121))throw Error('failed to recover valid link');
      }
      return pipe;
    }
    const fill=await make(2,'plane__vertex','plane_color_fragment',0,[2,0,64038,4],550);
    const path=await make(3,'path_exterior_vertex','path_exterior_fragment',1,[25,720896,63603,12],115);
    const accum=await make(7,'plane__vertex','accumulator_coverage_fragment_depth',2,[1105,1245184,63603,204],115);
    const seed=await make(8,'plane__vertex','filter_distance_fragment',0,[131103,0,63553,12],65);
    const step=await make(9,'plane__vertex','filter_distance_fragment',0,[196639,0,63553,12],65);
    const finish=await make(10,'plane__vertex','filter_distance_fragment',0,[262175,0,63553,12],65);
    const xr=await make(11,'path_exterior_vertex','path_exterior_fragment',1,[25,720896,64038,4],550);
    const signed=await make(12,'plane__vertex','filter_distance_fragment',0,[393247,0,63553,44],65);
    const normals=await make(13,'plane__vertex','filter_distance_fragment',0,[589855,0,64038,4],550);
    const blur=await make(14,'plane__vertex','filter_blur_fragment',0,[33816606,0,63553,12],65);
    const accumXR=await make(15,'plane__vertex','accumulator_coverage_fragment_depth',2,[1105,1245184,64038,196],550);
    const nonzero=await make(16,'plane__vertex','accumulator_coverage_fragment_depth',2,[81,1245184,64038,196],550);
    const colorMask=await make(17,'plane__vertex','accumulator_color_fragment',0,[82,131072,63603,76],115);
    const blur4=await make(18,'plane__vertex','filter_blur_fragment',0,[63242270,0,63568,0],80);
    const fill16=await make(19,'plane__vertex','plane_color_fragment',0,[2,0,63603,12],115);
    await make(23,'plane__vertex','plane_color_fragment',0,[2,0,63568,0],80);
    const path8=await make(24,'path_exterior_vertex','path_exterior_fragment',1,[25,720896,63568,0],80);
    const stretch=await make(25,'plane_image_stretch_vertex','plane_image_stretch_fragment',0,[1048643,131072,63568,0],80);
    const multiply=await make(26,'plane__vertex','filter_color_fragment',0,[28,0,63568,32],80);
    const accum8=await make(27,'plane__vertex','accumulator_coverage_fragment_depth',2,[1105,1245184,63568,192],80);
    const matrix=await make(29,'plane__vertex','filter_color_fragment',0,[8912924,0,63568,32],80);
    const imagePipe=(id,mode,fmt,end=0)=>make(id,'primitive_image_vertex','primitive_image_fragment',0,[1115207,131072,mode,end],fmt);
    const image8=await imagePipe(50,63568,80);
    const image10=await imagePipe(51,63578,90);
    const image16=await imagePipe(52,63603,115,12);
    const alphaOnly=await imagePipe(53,1112074,10);
    const depthPipe=(id,mode)=>make(id,'primitive_image_vertex','primitive_image_fragment_depth',3,[1115207,mode,63568,128],80);
    const imageDepth=await depthPipe(54,1277952);
    const imageModulate=await depthPipe(55,1310720);
    const solid=await make(56,'primitive__vertex','primitive_color_fragment',0,[133,147456,64038,68],550);
    const linear=await make(57,'primitive_gradient_vertex','primitive_gradient_fragment',0,[1094,0,63603,12],115);
    const cubic=await make(58,'primitive_gradient_vertex','primitive_gradient_fragment',0,[58720390,147456,63603,76],115);
    const lines=await make(59,'path_exterior_vertex','path_exterior_fragment',1,[89,753664,63603,12],115);
    const alternate=await make(60,'path_exterior_vertex','path_exterior_fragment',1,[25,753664,63568,0],80);
    await make(61,'plane_image_stretch_vertex','plane_image_stretch_fragment',0,[1048643,131072,63603,12],115);
    const cubic8=await make(62,'primitive_gradient_vertex','primitive_gradient_fragment',0,[58720390,147456,63568,64],80);
    const mix=await make(63,'primitive__vertex','primitive_color_fragment',0,[69,16384,64038,101],550);
    const mixedCubic=await make(64,'primitive_gradient_vertex','primitive_gradient_fragment',0,[58720326,16384,63603,109],115);
    const clamped=await make(65,'custom_effect_vertex','custom_effect_fragment',0,[1125,131073,64038,4],550,'clampToEdges_v1');
    const alpha=await make(66,'alpha_effect_vertex','alpha_effect_fragment',0,[228,0,63568,32],80);
    const highlight=await make(67,'primitive_custom_vertex','primitive_custom_fragment_depth',4,[65672,1245185,63603,140],115,'glassHighlight_v1');
    const multiplyImage=await make(68,'primitive_image_vertex','primitive_image_fragment',0,[76546119,1638400,63603,61],115);
    const resolve2=await make(69,'plane__vertex','accumulator_color_fragment',0,[82,163840,63603,76],115);
    const resolve2b=await make(70,'plane__vertex','accumulator_color_fragment',0,[82,163840,63568,64],80);
    const mixed8=await make(71,'primitive_gradient_vertex','primitive_gradient_fragment',0,[58720326,16384,63568,97],80);
    const rampDepth=await make(72,'primitive_gradient_vertex','primitive_gradient_fragment_depth',4,[58721350,1245184,63603,140],115);
    const tint=await make(73,'primitive_image_vertex','primitive_image_fragment',0,[68157511,1638400,63603,45],115);
    const maskedMatrix=await make(74,'plane__vertex','filter_color_fragment',0,[6291484,147456,63603,109],115);
    const edgeDepth=await make(75,'primitive_image_vertex','primitive_image_fragment_depth',3,[1048711,1245184,64038,132],550);
    const threshold=await make(76,'plane__vertex','filter_distance_fragment',0,[31,0,64038,36],550);
    const edgeImage=await make(77,'primitive_image_vertex','primitive_image_fragment',0,[1048711,131072,63568,0],80);
    const spillAdd=await make(78,'plane__vertex','spill_fragment',0,[35,2818048,63603,45],115);
    const spillMask=await make(79,'plane__vertex','spill_fragment',0,[35,147456,63568,64],80);
    const maskedImage=await make(80,'primitive_image_vertex','primitive_image_fragment',0,[1048647,147456,63603,76],115);
    const tintDepth=await make(81,'primitive_image_vertex','primitive_image_fragment_depth',3,[68157575,1245184,63603,140],115);
    const direct=await make(82,'primitive_image_vertex','primitive_image_fragment',0,[1048647,131072,63568,0],80);
    const converted=await make(83,'primitive_image_vertex','primitive_image_fragment',5,[1083179143,163840,63568,16],80);
    const toLayer=await make(84,'primitive_image_vertex','primitive_image_fragment',5,[1074790535,163840,63568,0],80);
    const rounded=await make(85,'primitive__vertex','primitive_coverage_fragment_depth',4,[260,1245184,63603,140],115);
    const rampModulate=await make(86,'primitive_gradient_vertex','primitive_gradient_fragment_depth',4,[58721350,1310720,63603,140],115);
    const maskedMultiply=await make(87,'primitive_image_vertex','primitive_image_fragment',0,[76546119,1654784,63603,125],115);
    const maskedTint=await make(88,'primitive_image_vertex','primitive_image_fragment',0,[68157511,1654784,63603,109],115);
    const minimum=await make(89,'primitive_image_vertex','primitive_image_fragment',0,[1115207,1048576,63603,12],115);
    const colorTransfer=await make(90,'plane__vertex','filter_color_fragment',0,[14876700,0,63603,60],115);
    const flatConverted=await make(91,'primitive_image_vertex','primitive_image_fragment',5,[1083179079,163840,63568,16],80);
    const flatImage=await make(92,'primitive_image_vertex','primitive_image_fragment',5,[1074790471,163840,63568,0],80);
    const inverse=await make(93,'primitive__vertex','primitive_coverage_fragment_depth',4,[19716,1409024,63603,142],115);
    const clipped=await make(94,'primitive_image_vertex','primitive_image_fragment',0,[1115207,147456,63603,76],115);
    const convertedImage=await make(95,'primitive_image_vertex','primitive_image_fragment',5,[9437255,163840,63568,16],80);
    const blur6=await make(96,'plane__vertex','filter_blur_fragment',0,[63307806,0,63568,0],80);
    const layerStretch=await make(97,'plane_image_stretch_vertex','plane_image_stretch_fragment',5,[1048643,163840,63568,0],80);
    const angular=await make(98,'primitive_gradient_vertex','primitive_gradient_fragment',5,[61870342,180224,63603,76],115);
    const layerLinear=await make(99,'primitive_gradient_vertex','primitive_gradient_fragment',5,[1094,32768,63603,12],115);
    const edges=await make(130,'path_edges_vertex','vertex_only',6,[23,0,63603,12],115);
    const alphaRamp=await make(131,'alpha_effect_vertex','alpha_effect_fragment',5,[31982820,32768,63603,44],115);
    const interior=await make(132,'path_interior_vertex','path_interior_fragment',1,[24,720896,63603,12],115);
    const stretchFloat=await make(133,'plane_image_stretch_vertex','plane_image_stretch_fragment',5,[1048643,163840,63603,12],115);
    const spillOffset=await make(134,'plane__vertex','spill_fragment',0,[35,2883584,63603,45],115);
    const straightEdges=await make(135,'path_edges_vertex','vertex_only',6,[87,0,63603,12],115);
    const layerTransfer=await make(136,'plane__vertex','filter_color_fragment',5,[14876700,32768,63603,60],115);
    const straightInterior=await make(137,'path_interior_vertex','path_interior_fragment',1,[88,720896,63603,12],115);
    const spillOver=await make(138,'plane__vertex','spill_fragment',0,[35,131072,63603,12],115);
    const straightExterior=await make(139,'path_exterior_vertex','path_exterior_fragment',1,[89,720896,63603,12],115);
    const tintedAlpha=await make(140,'primitive_image_vertex','primitive_image_fragment',0,[68224071,131072,1112074,0],10);
    const pathDistance=await make(141,'path_distance_vertex','path_distance_fragment',7,[26,983040,63603,12],115);
    const blurR16=await make(142,'plane__vertex','filter_blur_fragment',0,[63242270,0,63513,12],25);
    const normalsDst=await make(143,'plane__vertex','filter_distance_fragment',0,[655391,0,63603,44],115);
    const resolveDist=await make(144,'plane__vertex','accumulator_color_fragment',0,[146,131072,63603,76],115);
    const resolveDistAdd=await make(145,'plane__vertex','accumulator_color_fragment',0,[402,2818048,63603,109],115);
    const alphaCopy=await make(146,'plane__vertex','filter_distance_fragment',0,[65567,0,63603,44],115);
    const out=[];
    for(const mode of ['forward','reverse','sentinel','short','horizontal','occluded','double','curve','multi','bad-header','accumulate','folded','folded8','nonzero','color-mask','reuse','lines','straight-exterior','alternate','secondary','secondary8','vertex-edges','straight-edges','interior','interior-reverse','interior-lines','interior-lines-reverse']){
      gpu.pushErrorScope('validation');
      const scratch=[],encoder=gpu.createCommandEncoder();
      const tex=(id,format)=>{
        const v=new DataView(new ArrayBuffer(104));
        words(v,56,[format,2,32,32,1,1,1,1]);
        texture(cmd,id,v,519);
        const t=objects.get(id);
        scratch.push(t.handle);
        return t.handle;
      };
      cmd.allocated=0;cmd.capacity=65536;
      const color=tex(4,115),coverage=tex(5,105);
      const secondary=mode.startsWith('secondary')&&tex(80,mode==='secondary8'?80:115);
      tex(6,260);
      const pass=new DataView(new ArrayBuffer(152+88*3));
      words(pass,0,[3]);words(pass,24,[6]);words(pass,48,[2,0]);
      words(pass,88,[6]);words(pass,104,[2,0]);pass.setFloat64(40,1,true);
      words(pass,152,[4]);words(pass,200,[2,1]);
      words(pass,240,[5]);words(pass,288,[2,1]);
      pass.setFloat64(256,0.25,true);
      if(secondary){
        words(pass,328,[80]);words(pass,376,[2,1]);
        pass.setFloat64(360,1,true);
      }
      const render=new Render(pass,cmd,(id,at,n)=>{
        const b=objects.get(id);
        if(at<0||at+n>b.size)throw Error('binding out of bounds');
        return b.handle;
      },encoder,scratch,()=>{},()=>{});
      let next=30;
      const put=(array,table,slot,offset=0)=>{
        const size=array.byteLength+offset;
        const handle=gpu.createBuffer({size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC|
          GPUBufferUsage.STORAGE|GPUBufferUsage.INDEX});
        scratch.push(handle);gpu.queue.writeBuffer(handle,offset,array);
        if(table){objects.set(next,{kind:'buffer',handle,size});table.set(slot,[next++,offset]);}
        return handle;
      };
      const index={buffer:put(new Uint16Array([0,1,2,2,3,0])),size:12,offset:0,base:0,format:'uint16'};
      put(new Float32Array([2,0,0,2,-1,-1,2**31]),render.vertex,0);
      const params=new Uint16Array(18);
      params.set([0x3400,0x3800,0x3a00,0x3c00],14);
      put(params,render.fragment,0);
      const colored=mode==='color-mask'||mode==='reuse'||!!secondary;
      const depthOnly=mode==='vertex-edges'||mode==='straight-edges';
      const winding=mode.startsWith('interior');
      render.pipeline=colored||depthOnly?fill16:fill;
      render.ds={read:[255,255],write:[255,255],depthWriteEnabled:true,depthCompare:'less'};
      render.draw(0,6,1,0,index);
      const reverse=mode==='reverse',sign=reverse?-1:1;
      const globals=new Float32Array([1,0,0,1,0,0,1/16,1/16,0,0,mode==='occluded'?3*2**30:2**30,32,0]);
      if(winding)globals.set([4,4],8);
      put(globals,render.vertex,0);
      const start=reverse?28:4,x=5.25;
      let points=new Float32Array([0,0,0,0,0,0,x,start,0,1,mode==='sentinel'?NaN:x,start+8*sign,
          x,start+16*sign,x,mode==='horizontal'?start:start+24*sign]);
      const two=['curve','multi','lines','straight-exterior','alternate'].includes(mode);
      if(mode==='curve'||mode==='alternate'){
        points.set([0,0.5,x+8,12,x+8,20,x,28],8);
      }
      if(mode==='multi'){
        points=new Float32Array([...points.slice(0,8),0,1,x+2,8,x+4,12,x+6,16,0,1,x+4,20,x+2,24,x,28]);
        new Int32Array(points.buffer)[16]=1;
      }
      new Int32Array(points.buffer).set([mode==='bad-header'?0xffffffff:mode==='multi'?2:1,two?2:1]);
      if(mode==='lines'||mode==='straight-exterior'){
        points=new Float32Array([0,0,x,4,x+6,16,x,28]);
        new Int32Array(points.buffer)[0]=2;
      }
      if(depthOnly||winding){
        points=new Float32Array([0,0,0,0,0,0,4,4,
          0,1,12,4,20,4,28,4,0,1,28,12,28,20,28,28,0,1,20,28,12,28,4,28]);
        const words=new Int32Array(points.buffer);
        words.set([3,3]);words[16]=1;words[24]=2;
      }
      if(mode==='straight-edges'||mode.startsWith('interior-lines')){
        points=new Float32Array([0,0,4,4,28,4,28,28,4,28]);
        new Int32Array(points.buffer)[0]=3;
      }
      put(mode==='short'?points.slice(0,8):points,render.vertex,1,24);
      render.pipeline=mode==='straight-exterior'?straightExterior:mode==='lines'?lines:mode==='alternate'?alternate:mode==='multi'?xr:mode==='curve'?path8:path;
      render.ds={read:[255,255],write:[255,255],depthWriteEnabled:false,depthCompare:'less'};
      if(winding){
        render.pipeline=mode.startsWith('interior-lines')?straightInterior:interior;
        const order=mode.endsWith('reverse')?[0,6,5,0,10,9]:[0,5,6,0,9,10];
        render.draw(0,6,1,0,{...index,buffer:put(new Uint16Array(order))});
      }else if(depthOnly){
        const stencil={compare:'always',passOp:'replace'};
        render.stencilRef=3;render.pipeline=mode==='straight-edges'?straightEdges:edges;
        Object.assign(render.ds,{depthWriteEnabled:true,stencilFront:stencil,stencilBack:stencil});
        render.draw(0,6,1,0,{...index,buffer:put(new Uint16Array([0,1,3,3,5,0]))});
        // Both depth and stencil must have changed inside this rectangle.
        // Outside it the initial color must be left intact.
        const compare={compare:'equal'};
        render.ds={...render.ds,depthCompare:'greater',stencilFront:compare,stencilBack:compare};
        render.pipeline=fill16;
        put(new Float32Array([2,0,0,2,-1,-1,2**31]),render.vertex,0);
        const paint=params.slice();paint[14]=0x3c00;
        put(paint,render.fragment,0);
        render.draw(0,6,1,0,index);
      }else if(two){
        const buffer=put(new Uint16Array([0,1,2,2,3,0,4,5,6,6,7,4]));
        render.draw(0,12,1,0,{...index,buffer,size:24});
      }else render.draw(0,6,1,0,index);
      if(mode==='double'||mode.startsWith('folded')||mode==='nonzero')render.draw(0,6,1,0,index);
      const resolved=mode==='accumulate'||mode.startsWith('folded')||mode==='nonzero'||colored;
      if(resolved){
        render.pipeline=colored?colorMask:mode==='nonzero'?nonzero:mode==='folded8'?accum8:mode==='folded'?accumXR:accum;
        if(secondary)render.pipeline=mode==='secondary8'?resolve2b:resolve2;
        const u=new Float32Array(11);
        u.set([2,0,0,2,-1,-1,2**30]);new Uint16Array(u.buffer)[18]=0x3800;
        if(colored)new Float16Array(u.buffer).set([0.5,0.25,0,0.5],18);
        put(u,render.vertex,0);put(u,render.fragment,0);
        render.ds.depthWriteEnabled=!colored;
        render.draw(0,6,1,0,index);
        if(mode==='reuse'||secondary)render.draw(0,6,1,0,index);
      }
      render.end();
      const read=gpu.createBuffer({size:secondary?24576:16384,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      if(secondary)encoder.copyTextureToBuffer({texture:secondary},{buffer:read,bytesPerRow:256,offset:16384},[32,32]);
      for(const [i,t] of [color,coverage].entries())
        encoder.copyTextureToBuffer({texture:t},{buffer:read,bytesPerRow:256,offset:i*8192},[32,32]);
      gpu.queue.submit([encoder.finish()]);
      const error=await gpu.popErrorScope();
      if(error)throw Error(error.message.slice(0,512));
      await read.mapAsync(GPUMapMode.READ);
      const rgba=new Uint16Array(read.getMappedRange(),0,4096);
      const rg=new Float32Array(rgba.buffer,8192);
      let max=0;
      for(let i=0;i<1024;i++){

        const height=i>>5;
        let area=0;
        if(winding&&i%32>=4&&i%32<28&&height>=4&&height<28)area=mode.endsWith('reverse')?-1:1;
        if(height>=4&&height<28&&(['forward','reverse','double'].includes(mode)||two||resolved)){
          // Both cubic subdivisions and two independent lines trace
          // this pair of slopes. Integrate clipped scanline width.
          for(let j=0;j<64;j++){
            const edge=x+(two?6-Math.abs(height+(j+0.5)/64-16)/2:0);
            area+=Math.min(1,Math.max(0,(i%32)+1-edge))/64;
          }
          area*=sign*(mode==='double'||mode.startsWith('folded')||mode==='nonzero'?2:1);
        }
        const rgbaExpected=new Float16Array(params.buffer,28,4).slice();
        if(depthOnly&&i%32>=4&&i%32<28&&height>=4&&height<28)rgbaExpected[0]=1;
        if(secondary){
          const expected=[area*0.5,area*0.25,1-area*0.5,area*0.5];
          const bytes=mode==='secondary8';
          const offset=(i>>5)*256+(i%32)*(bytes?4:8);
          const pixel=bytes?new Uint8Array(rgba.buffer,16384+offset,4):new Float16Array(rgba.buffer,16384+offset,4);
          for(let k=0;k<4;k++){
            const actual=bytes?pixel[[2,1,0,3][k]]/255:pixel[k];
            if(!(Math.abs(actual-expected[k])<=(bytes?1/255:0)))throw Error(mode+' secondary '+i+' '+k+' '+actual+' expected '+expected[k]);
          }
        }else if(colored)for(let k=0;k<4;k++)
          rgbaExpected[k]=[0.5,0.25,0,0.5][k]*area+rgbaExpected[k]*(1-area*0.5);
        for(let k=0;k<4;k++)if(rgba[i*4+k]!==new Uint16Array(rgbaExpected.buffer)[k])
          throw Error('plane '+mode+' '+i+' '+k+' got '+new Float16Array(rgba.buffer)[i*4+k]+' expected '+rgbaExpected[k]);
        const red=mode==='nonzero'?0.5*Math.min(area,1):resolved&&!colored?0.5*Math.min(area,2-area):0.25;
        if(resolved)area=0;
        if(rg[2*i]!==red)throw Error('red '+mode+' '+i+' '+red+' vs '+rg[2*i]);
        max=Math.max(max,Math.abs(area-rg[i*2+1]));
        if(!(max<=1e-5))throw Error('edge '+mode+' '+i+' '+area+' vs '+rg[i*2+1]);
      }
      out.push({mode,compared:1024,maxError:max});
      read.unmap();read.destroy();
      for(const h of scratch)h.destroy();
    }
    for(const [mode,pipe] of [['seed',seed],['step',step],['finish',finish],['signed',signed],['normals',normals],['blur',blur],['blur4',blur4],['blur6',blur6],['stretch',stretch],['pixel-stretch',stretch],['multiply',multiply],['matrix',matrix],['transparent',matrix]]){
      const image=pipe===stretch||pipe===multiply||pipe===matrix;
      const byteBlur=pipe===blur4||pipe===blur6;
      const isSigned=pipe===signed,isNormal=pipe===normals,isBlur=pipe===blur||byteBlur;
      const initial=mode==='seed'||isSigned,delta=mode==='step'?2:1,project=mode==='finish';
      gpu.pushErrorScope('validation');
      const scratch=[],encoder=gpu.createCommandEncoder();
      cmd.capacity=131072;cmd.allocated=0;
      const tex=(id,format,w=32,h=32)=>{
        const v=new DataView(new ArrayBuffer(104));
        words(v,56,[format,2,w,h,1,1,1,1]);
        texture(cmd,id,v,519);
        const t=objects.get(id);
        scratch.push(t.handle);
        return t;
      };
      const target=tex(4,byteBlur||image?80:isNormal?550:65),input=tex(5,initial||image?115:65);
      tex(6,260);
      const pass=new DataView(new ArrayBuffer(152+88*3));
      words(pass,0,[3]);words(pass,24,[6]);words(pass,48,[2,0]);
      words(pass,88,[6]);words(pass,104,[2,0]);pass.setFloat64(40,1,true);
      words(pass,152,[4]);words(pass,200,[2,1]);
      pass.setFloat64(168,image?0.8:isSigned?0.375:0,true);
      pass.setFloat64(176,image?0.4:isSigned?0.5:0.125,true);
      if(image){pass.setFloat64(184,0.2,true);pass.setFloat64(192,1,true);}
      if(pipe===matrix){
        pass.setFloat64(168,0.6,true);
        pass.setFloat64(192,mode==='matrix'?0.8:0,true);
      }
      const render=new Render(pass,cmd,(id,at,n)=>{
        const b=objects.get(id);
        if(at<0||at+n>b.size)throw Error('binding out of bounds');
        return b.handle;
      },encoder,scratch,()=>{},()=>{});
      const insert=(id,array,extra=0)=>{
        const size=array.byteLength;
        const handle=gpu.createBuffer({size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC|extra});
        scratch.push(handle);gpu.queue.writeBuffer(handle,0,array);
        objects.set(id,{kind:'buffer',handle,size});return handle;
      };
      // The raster pixel centre addresses (x+1,y) inside the source.
      const u=new Float32Array(isBlur?40:image?18:16);
      u.set([2,0,0,2,-1,-1,2**30,1,0,2.5,1.5,29.5,30.5,0.5,0.5,delta]);
      if(isBlur){
        u.set([1,1,1,0,2.5,1.5,29.5,30.5,0.5,0,1.5,0],7);
        u.set([0.375,0.125],31);
        if(pipe===blur4){u.set([2.5,0,3.5,0],19);u.set([0.125,0.125,0.125,0.125],31);}
        if(pipe===blur6){u.set([2.5,0,3.5,0,4.5,0,5.5,0],19);u.set([0.125,0.125,0.0625,0.0625,0.0625,0.0625],31);}
      }
      if(pipe===stretch){
        const scale=mode==='stretch'?0.5:16;
        u.set([-scale,0,0,-scale,scale,scale],7);
        const state=new DataView(samp.buffer.slice(0));
        words(state,68,[mode==='stretch'?3:0]);
        sampler(cmd,28,state,0);
        render.samplers.set(0,objects.get(28));
      }
      if(pipe===multiply)new Float16Array(u.buffer).set([0.75,0.25,0.5,0.5],14);
      if(pipe===matrix)new Float16Array(u.buffer).set([
        0,0.5,0,0, 0,0,1,0, 1,0,0,0, 0,0,0,0.5, 0.125,0,0,mode==='transparent'?0.25:0
      ],14);
      insert(30,u);
      render.vertex.set(0,[30,0]);render.fragment.set(0,[30,0]);
      render.pipeline=pipe;
      render.textures.set(0,input);
      const raw=new Float16Array(1024*(initial||image?4:2));
      if(image){
        for(let i=0;i<1024;i++)raw.set([(i%32)/64,(i>>5)/64,0.125,0.5],i*4);
      }else if(initial){
        for(let i=0;i<1024;i++){
          const x=i%32;
          raw[4*i+3]=x<12||x>=21?0:x===12?0.25:1;
        }
        const table=tex(31,25,2,2);
        render.textures.set(1,table);
        gpu.queue.writeTexture({texture:table.handle},new Float16Array([0.25,0.75,0.25,0.75]),{bytesPerRow:4},[2,2]);
      }else if(isNormal||isBlur){
        for(let i=0;i<1024;i++){
          const x=i%32,y=i>>5;
          raw[2*i]=x<21?(x+2*y)/128:0;
          raw[2*i+1]=isNormal&&x<5?0:0.75;
        }
      }else{
        raw.fill(65504);
        for(const [x,y,a,b] of [[5,8,0,0],[7,8,0,0],[13,15,0.25,0.25],[20,10,-0.25,0.125],[30,4,0,0]]){
          raw.set([a,b],(y*32+x)*2);
        }
      }
      gpu.queue.writeTexture({texture:input.handle},raw,{bytesPerRow:raw.byteLength/32},[32,32]);
      const buffer=insert(32,new Uint16Array([0,1,2,2,3,0]),GPUBufferUsage.INDEX);
      render.draw(0,6,1,0,{buffer,size:12,offset:0,base:0,format:'uint16'});
      render.end();
      const read=gpu.createBuffer({size:8192,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      encoder.copyTextureToBuffer({texture:target.handle},{buffer:read,bytesPerRow:256},[32,32]);
      gpu.queue.submit([encoder.finish()]);
      const error=await gpu.popErrorScope();
      if(error)throw Error(error.message.slice(0,512));
      await read.mapAsync(GPUMapMode.READ);
      const actual=byteBlur||image?new Uint8Array(read.getMappedRange()):new Float16Array(read.getMappedRange());
      let max=0,changed=0;
      const clamp=x=>Math.min(31,Math.max(0,Math.floor(x)));
      const sample=(x,y)=>(clamp(y)*32+clamp(x))*(initial?4:2);
      for(let j=0;j<1024;j++){
        const x=j%32+1,y=j>>5;
        if(image){
          const expected=mode==='transparent'?[0,0,0.03125,0.25]:mode==='matrix'?[0.2,0.15,0.15,0.4]:pipe===stretch?
            [0.225,y/64+0.2,(32-x)/64+0.4,1]:[0.1,0.1,0.6,0.5];
          const base=y*256+4*(j%32);
          for(let k=0;k<4;k++){
            const err=Math.abs(actual[base+k]-Math.round(expected[k]*255))/255;
            if(!(err<=1/255))throw Error(mode+' chans '+k+' i '+j+' '+actual[base+k]+' vs '+expected[k]);
            max=Math.max(max,err);
          }
          changed++;
          continue;
        }
        const valid=(dx,dy)=>(!dx||x+dx>=2&&x+dx<=29)&&(!dy||y+dy>=1&&y+dy<=30);
        let a=65504,b=65504;
        let c=0,d=0;
        if(isSigned){
          b=0.5+(raw[sample(x,y)+3]<0.5?-1:1)*0.3125;
          a=b-0.5;
        }else if(isBlur){
          a=0;b=0.125;
          const taps=pipe===blur6?Array.from({length:12},(_,i)=>[i-5.5,Math.abs(i-5.5)<2?0.125:0.0625]):
            pipe===blur4?Array.from({length:8},(_,i)=>[i-3.5,0.125]):
            [[-1.5,0.125],[-0.5,0.375],[0.5,0.375],[1.5,0.125]];
          for(const [dx,w] of taps){
            const sx=Math.max(2,Math.min(29,x+dx)),sy=Math.max(1,Math.min(30,y));
            a+=(raw[sample(sx,sy)]+raw[sample(Math.ceil(sx),sy)])*0.5*w;
          }
        }else if(isNormal){
          a=0;b=0;
          if(x>=3&&x<=28&&y>=2&&y<=29&&raw[sample(x,y)+1]){
            a=raw[sample(x,y)+1];d=1;
            const gx=raw[sample(x+1,y)]-raw[sample(x-1,y)];
            const gy=raw[sample(x,y+1)]-raw[sample(x,y-1)];
            const k=0.5/(Math.hypot(gx,gy)||1);
            b=0.5+gx*k;c=0.5+gy*k;
          }
        }else if(initial){
          let gx=0,gy=0;
          for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++){
            if(!valid(dx,dy))continue;
            const v=raw[sample(x+dx,y+dy)+3];
            gx+=dx*(dy?1:2)*v;gy+=dy*(dx?1:2)*v;
          }
          const len=Math.hypot(gx,gy),v=raw[sample(x,y)+3];
          if(len**2>15||len**2>0.5&&v>0.0026035308837890625&&v<0.99755859375){
            const f=Math.max(0.25,Math.min(0.75,v))/len;
            a=gx*f;b=gy*f;
          }
        }else{
          let min=Infinity;
          for(const [i,k] of [[0,0],[0,-1],[-1,0],[1,0],[0,1],[-1,-1],[1,-1],[-1,1],[1,1]]){
            const dx=i*delta,dy=k*delta;
            if(!valid(dx,dy))continue;
            const off=sample(x+dx,y+dy),sx=raw[off]+dx,sy=raw[off+1]+dy;
            const d=sx*sx+sy*sy;
            if(d<min){min=d;a=sx;b=sy;}
          }
          if(project&&min<4){
            const off=sample(x+a+0.5,y+b+0.5),vx=raw[off],vy=raw[off+1];
            const len=Math.hypot(vx,vy);
            if(len&&Math.abs(a*vy-b*vx)<len){
              const d=(a*vx+b*vy)/(len*len);
              a=vx*d;b=vy*d;
            }
          }
        }
        if(byteBlur){
          const i=y*256+4*(j%32);
          if(actual[i]!==0||actual[i+1]!==191||actual[i+3]!==255)throw Error('blur channels');
          max=Math.max(max,Math.abs(actual[i+2]-Math.round(a*255))/255);
          if(!(max<=1/255))throw Error('blur red');
          if(a>0)changed++;
          continue;
        }
        const i=y*128+(isNormal?4:2)*(j%32);
        if(isNormal)max=Math.max(max,Math.abs(actual[i+2]-Math.f16round(c)),Math.abs(actual[i+3]-d));
        max=Math.max(max,Math.abs(actual[i]-Math.f16round(a)),Math.abs(actual[i+1]-Math.f16round(b)));
        if(!(max<=0.001))throw Error(mode+' '+j+' '+[a,b]+' got '+[actual[i],actual[i+1]]);
        if(Math.max(Math.abs(a),Math.abs(b))<32&&Math.abs(a)+Math.abs(b)>0)changed++;
      }
      if(!changed)throw Error('empty field');
      out.push({mode,compared:1024,maxError:max,nonzeroInRange:changed});
      read.unmap();read.destroy();
      for(const h of scratch)h.destroy();
    }
    out.push(...await Probe.primitiveTests(cmd,{
      image8,image10,image16,alphaOnly,tintedAlpha,imageDepth,imageModulate,solid,linear,cubic,cubic8,mix,mixedCubic,
      clamped,alpha,highlight,multiplyImage,mixed8,rampDepth,tint,maskedMatrix,edgeDepth,threshold,edgeImage,
      spillAdd,spillMask,maskedImage,tintDepth,direct,converted,toLayer,rounded,rampModulate,maskedMultiply,maskedTint,minimum,colorTransfer,
      flatConverted,flatImage,inverse,clipped,convertedImage,layerStretch,angular,layerLinear,alphaRamp,stretchFloat,spillOffset,layerTransfer,spillOver
    },words));
    // Execute the 3 v7 RenderBox shaders on WebGPU and verify exact pixel outputs.
    {
      gpu.pushErrorScope('validation');
      const scratch=[],encoder=gpu.createCommandEncoder();
      const tex=(id,format)=>{
        const v=new DataView(new ArrayBuffer(104));
        words(v,56,[format,2,32,32,1,1,1,1]);
        texture(cmd,id,v,519);
        const t=objects.get(id);
        scratch.push(t.handle);
        return t;
      };
      const put=(id,array,extra=0)=>{
        const size=array.byteLength;
        const handle=gpu.createBuffer({size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC|extra});
        scratch.push(handle);gpu.queue.writeBuffer(handle,0,array);
        objects.set(id,{kind:'buffer',handle,size});return handle;
      };
      // 1) path_distance_vertex + path_distance_fragment: horizontal cubic segment from (8,16) to (24,16), radius=4.
      const col=tex(150,115),cov=tex(151,105),dep=tex(152,260);
      const pass=new DataView(new ArrayBuffer(152+88*3));
      words(pass,0,[3]);words(pass,24,[152]);words(pass,48,[2,0]);words(pass,88,[152]);words(pass,104,[2,0]);
      pass.setFloat64(40,1,true);
      words(pass,152,[150]);words(pass,200,[2,1]);
      words(pass,240,[151]);words(pass,288,[2,1]);
      const render=new Render(pass,cmd,(id,at,n)=>objects.get(id).handle,encoder,scratch,()=>{},()=>{});
      const pg=new Float32Array([1,0,0,1,0,0, 1/16,1/16, 0,0, 2**30, 32, 4.0]);
      put(153,pg);
      const segs=new ArrayBuffer(64);
      const su32=new Uint32Array(segs),sf32=new Float32Array(segs);
      su32[0]=1;su32[1]=1;sf32[6]=8;sf32[7]=16; // header: 1 cubic, 1 edge, P0=(8,16)
      su32[8]=0;sf32[9]=1;sf32[10]=12;sf32[11]=16;sf32[12]=20;sf32[13]=16;sf32[14]=24;sf32[15]=16;
      put(154,new Uint8Array(segs),GPUBufferUsage.STORAGE);
      render.vertex.set(0,[153,0]);render.vertex.set(1,[154,0]);
      render.pipeline=pathDistance;
      render.draw(0,6,1,0,{buffer:put(155,new Uint16Array([0,1,2,0,2,3]),GPUBufferUsage.INDEX),offset:0,size:12,base:0,format:'uint16'},3);
      render.end();
      const rd1=gpu.createBuffer({size:256*32,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      encoder.copyTextureToBuffer({texture:cov.handle},{buffer:rd1,bytesPerRow:256},[32,32]);
      // 2) filter_blur_fragment on R16Float (format 25)
      const r16Dst=tex(156,25),r16Src=tex(157,25);
      const r16Data=new Float16Array(1024);
      for(let i=0;i<1024;i++)r16Data[i]=(i%32)>=12&&(i%32)<20?1.0:0.0;
      gpu.queue.writeTexture({texture:r16Src.handle},r16Data,{bytesPerRow:64},[32,32]);
      const p2=new DataView(new ArrayBuffer(152+88*3));
      words(p2,0,[3]);words(p2,24,[152]);words(p2,48,[2,0]);words(p2,88,[152]);words(p2,104,[2,0]);
      pass.setFloat64(40,1,true);words(p2,152,[156]);words(p2,200,[2,1]);
      const r2=new Render(p2,cmd,(id,at,n)=>objects.get(id).handle,encoder,scratch,()=>{},()=>{});
      const u2=new Float32Array(40);
      u2.set([2,0,0,2,-1,-1,2**30, 1,1,0,0, 0.5,0.5,31.5,31.5, 0.5,0,1.5,0,2.5,0,3.5,0]);
      u2.set([0.125,0.125,0.125,0.125],31);
      put(158,u2);r2.vertex.set(0,[158,0]);r2.fragment.set(0,[158,0]);r2.textures.set(0,r16Src);r2.pipeline=blurR16;
      r2.draw(0,6,1,0,{buffer:objects.get(155).handle,offset:0,size:12,base:0,format:'uint16'},3);
      r2.end();
      const rd2=gpu.createBuffer({size:256*32,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      encoder.copyTextureToBuffer({texture:r16Dst.handle},{buffer:rd2,bytesPerRow:256},[32,32]);
      // 3) filter_distance_fragment 655391 (DISTANCE_NORMALS_DST) on RGBA16Float (format 115)
      const nDst=tex(159,115),nField=tex(160,65);
      const nfData=new Float16Array(2048);
      for(let i=0;i<1024;i++){const x=i%32,y=i>>5;nfData[2*i]=(x+2*y)/128;nfData[2*i+1]=0;}
      gpu.queue.writeTexture({texture:nField.handle},nfData,{bytesPerRow:128},[32,32]);
      const p3=new DataView(new ArrayBuffer(152+88*3));
      words(p3,0,[3]);words(p3,24,[152]);words(p3,48,[2,0]);words(p3,88,[152]);words(p3,104,[2,0]);
      words(p3,152,[159]);words(p3,200,[2,1]);p3.setFloat64(168,0.75,true);
      const r3=new Render(p3,cmd,(id,at,n)=>objects.get(id).handle,encoder,scratch,()=>{},()=>{});
      const u3=new Float32Array(16);
      u3.set([2,0,0,2,-1,-1,2**30, 0,0, 1.5,1.5,30.5,30.5, 0.5,0.5,1.0]);
      put(161,u3);r3.vertex.set(0,[161,0]);r3.fragment.set(0,[161,0]);r3.textures.set(0,nField);r3.pipeline=normalsDst;
      r3.draw(0,6,1,0,{buffer:objects.get(155).handle,offset:0,size:12,base:0,format:'uint16'},3);
      r3.end();
      const rd3=gpu.createBuffer({size:256*32,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      encoder.copyTextureToBuffer({texture:nDst.handle},{buffer:rd3,bytesPerRow:256},[32,32]);
      // 4) accumulator_color_fragment [402, 2818048, 63603, 109] (COLOR_RESOLVE_DISTANCE_ADD)
      const aCol=tex(162,115),aCov=tex(163,105);
      const aColData=new Float16Array(4096),aCovData=new Float32Array(2048);
      for(let i=0;i<1024;i++){
        aColData.set([0.25,0.25,0.25,0.75],i*4);
        aCovData[2*i]=0.5;aCovData[2*i+1]=(i%32)<16?1.25:0.25; // left: odd -> area=1.0; right: even -> area=0.5
      }
      gpu.queue.writeTexture({texture:aCol.handle},aColData,{bytesPerRow:256},[32,32]);
      gpu.queue.writeTexture({texture:aCov.handle},aCovData,{bytesPerRow:256},[32,32]);
      const p4=new DataView(new ArrayBuffer(152+88*3));
      words(p4,0,[3]);words(p4,24,[152]);words(p4,48,[2,0]);words(p4,88,[152]);words(p4,104,[2,0]);
      words(p4,152,[162]);words(p4,200,[1,1]);
      words(p4,240,[163]);words(p4,288,[1,1]);
      const r4=new Render(p4,cmd,(id,at,n)=>objects.get(id).handle,encoder,scratch,()=>{},()=>{});
      const u4=new Float32Array(11);
      u4.set([2,0,0,2,-1,-1,2**30]);
      new Float16Array(u4.buffer).set([0.5,0.25,0.125,0.5],18);
      put(164,u4);r4.vertex.set(0,[164,0]);r4.fragment.set(0,[164,0]);r4.pipeline=resolveDistAdd;
      r4.draw(0,6,1,0,{buffer:objects.get(155).handle,offset:0,size:12,base:0,format:'uint16'},3);
      r4.end();
      const rd4c=gpu.createBuffer({size:256*32,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      const rd4m=gpu.createBuffer({size:256*32,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      encoder.copyTextureToBuffer({texture:aCol.handle},{buffer:rd4c,bytesPerRow:256},[32,32]);
      encoder.copyTextureToBuffer({texture:aCov.handle},{buffer:rd4m,bytesPerRow:256},[32,32]);
      // 5) filter_distance_fragment 65567 (DISTANCE_ALPHA_COPY) on RGBA16Float (format 115)
      const acDst=tex(165,115);
      const acData=new Float16Array(4096);
      for(let i=0;i<1024;i++)acData.set([0.1,0.2,0.3,0.625],i*4);
      gpu.queue.writeTexture({texture:acDst.handle},acData,{bytesPerRow:256},[32,32]);
      const p5=new DataView(new ArrayBuffer(152+88*3));
      words(p5,0,[3]);words(p5,24,[152]);words(p5,48,[2,0]);words(p5,88,[152]);words(p5,104,[2,0]);
      words(p5,152,[165]);words(p5,200,[1,1]);
      const r5=new Render(p5,cmd,(id,at,n)=>objects.get(id).handle,encoder,scratch,()=>{},()=>{});
      r5.vertex.set(0,[161,0]);r5.fragment.set(0,[161,0]);r5.pipeline=alphaCopy;
      r5.draw(0,6,1,0,{buffer:objects.get(155).handle,offset:0,size:12,base:0,format:'uint16'},3);
      r5.end();
      const rd5=gpu.createBuffer({size:256*32,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      encoder.copyTextureToBuffer({texture:acDst.handle},{buffer:rd5,bytesPerRow:256},[32,32]);
      gpu.queue.submit([encoder.finish()]);
      const err=await gpu.popErrorScope();
      if(err)throw Error('v7/v8 RenderBox validation: '+err.message);
      await Promise.all([rd1.mapAsync(GPUMapMode.READ),rd2.mapAsync(GPUMapMode.READ),rd3.mapAsync(GPUMapMode.READ),rd4c.mapAsync(GPUMapMode.READ),rd4m.mapAsync(GPUMapMode.READ),rd5.mapAsync(GPUMapMode.READ)]);
      const d1=new Float32Array(rd1.getMappedRange());
      const centerDist=d1[16*64+16*2+1],offDist=d1[18*64+16*2+1],farDist=d1[4*64+16*2+1];
      if(!(Math.abs(centerDist-0.4375)<0.07&&centerDist>offDist&&offDist>0.1&&farDist===0))
        throw Error('path_distance unexpected: '+[centerDist,offDist,farDist]);
      const d2=new Float16Array(rd2.getMappedRange());
      const blurMid=d2[16*128+16],blurEdge=d2[16*128+12],blurOut=d2[16*128+2];
      if(!(Math.abs(blurMid-0.9375)<0.002&&Math.abs(blurEdge-0.5625)<0.002&&blurOut===0))
        throw Error('blur_r16 unexpected: '+[blurMid,blurEdge,blurOut]);
      const d3=new Float16Array(rd3.getMappedRange());
      const nPx=[d3[16*128+16*4],d3[16*128+16*4+1],d3[16*128+16*4+2],d3[16*128+16*4+3]];
      const gx=1/Math.hypot(1,2),gy=2/Math.hypot(1,2);
      if(!(Math.abs(nPx[0]-0.75)<0.002&&Math.abs(nPx[1]-(gx*0.5+0.5))<0.005&&Math.abs(nPx[2]-(gy*0.5+0.5))<0.005&&nPx[3]===1))
        throw Error('normals_dst unexpected: '+nPx);
      const d4c=new Float16Array(rd4c.getMappedRange()),d4m=new Float32Array(rd4m.getMappedRange());
      const oddCol=[d4c[16*128+8*4],d4c[16*128+8*4+1],d4c[16*128+8*4+2],d4c[16*128+8*4+3]];
      const evenCol=[d4c[16*128+24*4],d4c[16*128+24*4+1],d4c[16*128+24*4+2],d4c[16*128+24*4+3]];
      const oddMask=[d4m[16*64+8*2],d4m[16*64+8*2+1]];
      const evenMask=[d4m[16*64+24*2],d4m[16*64+24*2+1]];
      if(!(Math.abs(oddCol[0]-0.75)<0.002&&Math.abs(oddCol[1]-0.5)<0.002&&Math.abs(oddCol[2]-0.375)<0.002&&oddCol[3]===1&&
           Math.abs(evenCol[0]-0.5)<0.002&&Math.abs(evenCol[1]-0.375)<0.002&&Math.abs(evenCol[2]-0.3125)<0.002&&evenCol[3]===1&&
           oddMask[0]===0.5&&oddMask[1]===0&&evenMask[0]===0.5&&evenMask[1]===0))
        throw Error('resolve_dist_add unexpected: '+JSON.stringify({oddCol,evenCol,oddMask,evenMask}));
      const d5=new Float16Array(rd5.getMappedRange());
      const acPx=[d5[16*128+16*4],d5[16*128+16*4+1],d5[16*128+16*4+2],d5[16*128+16*4+3]];
      if(!acPx.every(c=>Math.abs(c-0.625)<0.001))
        throw Error('alpha_copy unexpected: '+acPx);
      out.push({mode:'path-distance',centerDist,offDist,farDist},{mode:'blur-r16',blurMid,blurEdge,blurOut},{mode:'normals-dst',nPx},{mode:'resolve-dist-add',oddCol,evenCol},{mode:'alpha-copy',acPx});
      rd1.unmap();rd1.destroy();rd2.unmap();rd2.destroy();rd3.unmap();rd3.destroy();rd4c.unmap();rd4c.destroy();rd4m.unmap();rd4m.destroy();rd5.unmap();rd5.destroy();
      for(const h of scratch)h.destroy();
    }
    // 6) Verify programmable rg32float blend fallback when float32-blendable is absent
    {
      const adapter2=await navigator.gpu.requestAdapter();
      const gpuNoF32=await adapter2.requestDevice({requiredFeatures:['depth32float-stencil8','float32-filterable','shader-f16']});
      const fbNotes=[],fbObjs=new Map(),fbCmd={gpu:gpuNoF32,compiler:instance.exports,objects:fbObjs,log:s=>fbNotes.push(s),allocated:0,capacity:1<<20};
      fbObjs.set(1,{kind:'library',size:bytes.length,next:bytes.length,bytes});
      const desc=new Uint8Array(620),dv=new DataView(desc.buffer);
      words(dv,24,[1,0,1,0,496,'path_distance_vertex'.length,528,'path_distance_fragment'.length]);
      desc.set(new TextEncoder().encode('path_distance_vertex'),496);
      desc.set(new TextEncoder().encode('path_distance_fragment'),528);
      words(dv,64,[568,1]);words(dv,568,[0,36,26,983040,63603,12]);
      words(dv,96,[1,3,260,260,4]);
      words(dv,128,[115,0,1,0,0,1,0,0,0]);
      words(dv,168,[105,1,1,1,4,1,1,4,4]);
      words(dv,208,[115,0,1,0,0,1,0,0,0]);
      await pipeline(fbCmd,201,desc,1);
      const fbPipe=fbObjs.get(201);
      if(!fbPipe)throw Error('no-f32-blend pipeline failed: '+fbNotes.at(-1));
      gpuNoF32.pushErrorScope('validation');
      const fbScratch=[],fbEnc=gpuNoF32.createCommandEncoder();
      const fbTex=(id,fmt)=>{const v=new DataView(new ArrayBuffer(104));words(v,56,[fmt,2,32,32,1,1,1,1]);texture(fbCmd,id,v,519);const t=fbObjs.get(id);fbScratch.push(t.handle);return t;};
      const fbPut=(id,arr,usage=GPUBufferUsage.UNIFORM)=>{const b=gpuNoF32.createBuffer({size:Math.max(16,Math.ceil(arr.byteLength/16)*16),usage:usage|GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC});gpuNoF32.queue.writeBuffer(b,0,arr);fbObjs.set(id,{kind:'buffer',handle:b,size:b.size});fbScratch.push(b);return b;};
      const fbCol=fbTex(10,115),fbCov=fbTex(11,105),fbDep=fbTex(12,260);
      const fbPass=new DataView(new ArrayBuffer(152+88*3));
      words(fbPass,0,[3]);words(fbPass,24,[12]);words(fbPass,48,[2,0]);words(fbPass,88,[12]);words(fbPass,104,[2,0]);fbPass.setFloat64(40,1,true);
      words(fbPass,152,[10]);words(fbPass,200,[2,1]);words(fbPass,240,[11]);words(fbPass,288,[2,1]);
      const fbRender=new Render(fbPass,fbCmd,(id)=>fbObjs.get(id).handle,fbEnc,fbScratch,()=>{},()=>{});
      fbPut(13,new Float32Array([1,0,0,1,0,0, 1/16,1/16, 0,0, 2**30, 32, 4.0]));
      const segs=new ArrayBuffer(64);
      const su32=new Uint32Array(segs),sf32=new Float32Array(segs);
      su32[0]=1;su32[1]=1;sf32[6]=8;sf32[7]=16;
      su32[8]=0;sf32[9]=1;sf32[10]=12;sf32[11]=16;sf32[12]=20;sf32[13]=16;sf32[14]=24;sf32[15]=16;
      fbPut(14,new Uint8Array(segs),GPUBufferUsage.STORAGE);
      fbRender.vertex.set(0,[13,0]);fbRender.vertex.set(1,[14,0]);fbRender.pipeline=fbPipe;
      fbRender.draw(0,6,1,0,{buffer:fbPut(15,new Uint16Array([0,1,2,0,2,3]),GPUBufferUsage.INDEX),offset:0,size:12,base:0,format:'uint16'},3);
      fbRender.end();
      const fbRd=gpuNoF32.createBuffer({size:256*32,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
      fbEnc.copyTextureToBuffer({texture:fbCov.handle},{buffer:fbRd,bytesPerRow:256},[32,32]);
      gpuNoF32.queue.submit([fbEnc.finish()]);
      const fbErr=await gpuNoF32.popErrorScope();
      if(fbErr)throw Error('no-f32-blend validation: '+fbErr.message);
      await fbRd.mapAsync(GPUMapMode.READ);
      const fd=new Float32Array(fbRd.getMappedRange());
      const fbCenter=fd[16*64+16*2+1],fbFar=fd[4*64+16*2+1];
      if(!(Math.abs(fbCenter-0.4375)<0.07&&fbFar===0))throw Error('no-f32-blend unexpected: '+[fbCenter,fbFar]);
      out.push({mode:'no-f32-blend-fallback',fbCenter,fbFar});
      fbRd.unmap();fbRd.destroy();
      for(const h of fbScratch)h.destroy();
      gpuNoF32.destroy();
    }
    if(uncaught.length)throw Error(uncaught[0]);
    gpu.destroy();
    return {result:out,variants:Object.fromEntries(variants),rejectedDescriptors};
  },{encoded:readFileSync('../metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm').toString('base64'),
    compare:traceFiles.length>0});
  assert.deepEqual(errors,[]);assert.deepEqual(before,stamp());
  if(traceFiles.length){
    assert.ok(!insideCase,'Unterminated test case');
    assert.equal(tested.size,Object.values(result.variants).flat().length,'Incomplete or duplicate test trace');
    const observed=new Set();
    for(const file of traceFiles){
      const rows=readFileSync(file,'utf8').split(/\r?\n/).filter(s=>s.startsWith('RBTRACE '));
      assert.ok(rows.length,'No RenderBox requests in trace');
      for(const row of rows)observed.add(row);
    }
    const matched=[...observed].filter(row=>tested.has(row)).length;
    result.trace={tested:tested.size,observed:observed.size,matched,unmatched:observed.size-matched};
  }
  console.log(JSON.stringify({browser:browser.version(),...result}));
}finally{await browser.close();}
