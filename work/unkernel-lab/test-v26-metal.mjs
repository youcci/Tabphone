// SPDX-License-Identifier: AGPL-3.0-only
// Tabphone v26 Metal host: deferred pipelines, bind group and texture reuse,
// batched shadow diffs, display wakeups and vsync presents. Needs no browser.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test as nodeTest} from 'node:test';
import {MetalCommands} from '../app/metal-commands.mjs';
import {MetalDisplay} from '../app/metal-display.mjs';
import {MetalLink} from '../app/guest-metal.mjs';
import {setPipelineCache} from '../app/metal-pipeline.mjs';
import {cachedDynamicBindGroup,gpuView} from '../app/metal-view.mjs';
import {VirtualMetal} from '../app/virtual-metal.mjs';
import {openOpfsPipelineCache} from './opfs-pipeline-cache.mjs';

// A wait that never ends has to fail, not hang the file.
const test=(name,run)=>nodeTest(name,{timeout:10000},run);
globalThis.GPUBufferUsage={MAP_READ:1,COPY_SRC:4,COPY_DST:8,INDEX:16,VERTEX:32,UNIFORM:64,STORAGE:128,INDIRECT:256};
globalThis.GPUTextureUsage={COPY_SRC:1,COPY_DST:2,TEXTURE_BINDING:4,STORAGE_BINDING:8,RENDER_ATTACHMENT:16};
globalThis.GPUMapMode={READ:1};

// Guest wire format.
const page=4096,base=2**40;
const set=(v,p,...xs)=>xs.forEach((x,i)=>v.setUint32(p+4*i,x,true));
const word=(v,p,...xs)=>xs.forEach((x,i)=>v.setBigUint64(p+8*i,BigInt(x),true));
const u32=(b,p)=>new DataView(b.buffer,b.byteOffset).getUint32(p,true);
const u64=(b,p)=>Number(new DataView(b.buffer,b.byteOffset).getBigUint64(p,true));
function build(n,fill){
  const b=new Uint8Array(n);
  fill(new DataView(b.buffer),b);
  return b;
}
const join=(...parts)=>new Uint8Array(Buffer.concat(parts));
const op=(tag,...args)=>build(8+8*args.length,v=>{set(v,0,tag,8+8*args.length);word(v,8,...args);});
const message=(type,size,id,fill=()=>{})=>build(size,(v,b)=>{set(v,0,type,size);word(v,16,id);fill(v,b);});
const destroy=id=>message(513,24,id);
const sharedBuffer=(id,at,size)=>message(517,48,id,v=>word(v,32,at,size));
const texture=(id,{fmt=80,w=16,h=16,mips=1,place=0}={})=>message(519,104,id,v=>{
  word(v,48,place);set(v,56,fmt,2,w,h,1,mips,1,1);});
const linearTexture=(id,buffer,offset,w,h)=>message(539,112,id,v=>{
  word(v,32,buffer,offset,w*4);set(v,64,80,2,w,h,1,1,1,1);});
const sampler=(id,address=0)=>message(522,80,id,v=>{set(v,24,1,1,0,address,address,0,0,0,1);set(v,68,1);});
const sharedEvent=id=>message(528,32,id);
const signalEvent=(id,value)=>message(538,32,id,v=>word(v,24,value));
const renderPass=(...colors)=>build(160+88*colors.length,b=>{
  set(b,0,1,b.byteLength);
  const v=new DataView(b.buffer,8);
  set(v,0,colors.length);
  colors.forEach(({id,load=2,store=1,level=0,clear=0},i)=>{
    const p=152+88*i;
    word(v,p,id);
    for(let c=0;c<4;c++)v.setFloat64(p+16+8*c,clear,true);
    set(v,p+48,load,store);set(v,p+60,level);
  });
});
const end=op(4),blits=op(3);
const upload=(buffer,offset,pitch,id,w,h,mip=0,x=0,y=0)=>op(12289,buffer,id,offset,pitch,0,w,h,1,0,mip,x,y,0);
const readback=(id,buffer,offset,pitch,w,h,mip=0)=>op(12291,id,buffer,0,mip,0,0,0,w,h,1,offset,pitch,0);
function pipelineMessage(id,library,{vs,fs,fmt=80,mask=15,attributes,stride,constants=0}){
  return message(525,640+40*constants,id,(v,b)=>{
    word(v,24,library,library);
    b.set(new TextEncoder().encode(vs),496);b.set(new TextEncoder().encode(fs),528);
    set(v,40,496,vs.length,528,fs.length);
    set(v,72,640,constants);set(v,80,560,1,576,attributes.length);
    set(v,96,1,1,0,0,4);set(v,128,fmt);set(v,160,mask);
    set(v,560,1,stride,1,1);
    attributes.forEach((a,i)=>set(v,576+16*i,...a));
  });
}
// The smallest translated pipeline: a uniform buffer and no textures.
const pathPipeline=(id,library,mask)=>pipelineMessage(id,library,{vs:'path_blit_vert_lph',fs:'attachment_clear_frag_lph',
  mask,stride:24,attributes:[[0,29,0,1],[1,29,8,1],[2,29,16,1]]});
// QuartzCore's general one, here with a single sampled color texture.
const layerPipeline=(id,library,fmt,constants)=>pipelineMessage(id,library,{vs:'fixed_vert_lph_spc',fs:'fixed_frag_lph_cph',
  fmt,constants,stride:32,attributes:[[0,31,0,1],[1,27,16,1],[2,27,24,1],[3,9,28,1]]});

// Every stage translates to the same text, because the software GPU below
// ignores shaders. Bit 1 of the fragment resources asks for a source texture,
// and bits 17 up for one extra color per function constant.
function compiler(){
  const memory=new WebAssembly.Memory({initial:1}),code=new TextEncoder().encode('fn guest(){}');
  let profile,colors;
  return {memory,reserve:()=>1024,result:()=>0,textured_stage:()=>0,fixed_bindings:()=>profile===10?2|colors<<17:0,
    compile_with_constants(p,n){profile=p;colors=n/40;new Uint8Array(memory.buffer).set(code);return code.length;}};
}

// A software WebGPU. Copies and clears move real bytes, and a draw mixes its
// inputs into the target, so any wrong or stale pixel reaches a readback.
const texel={r8unorm:1,bgra8unorm:4,rgba8unorm:4,rgba16float:8};
function softGpu(){
  const live=new Set(),made={textures:0,groups:0,submits:0};
  const own=r=>{live.add(r);r.destroy=()=>live.delete(r);return r;};
  const used=r=>assert.ok(live.has(r),'a submission uses a destroyed resource');
  const level=(t,mip)=>{
    const w=Math.max(1,t.size[0]>>mip),h=Math.max(1,t.size[1]>>mip),n=texel[t.format];
    return {w,h,n,data:t.levels[mip]??=new Uint8Array(w*h*n)};
  };
  const region=r=>{
    used(r.buffer??r.texture);
    if(r.buffer)return {data:r.buffer.data,at:y=>(r.offset??0)+y*(r.bytesPerRow??0)};
    const {w,n,data}=level(r.texture,r.mipLevel??0),[x,y0]=r.origin??[0,0];
    return {data,n,at:y=>((y0+y)*w+x)*n};
  };
  const copy=(from,to,[w,h=1])=>{
    const a=region(from),b=region(to),n=w*(a.n??b.n);
    for(let y=0;y<h;y++)b.data.set(a.data.subarray(a.at(y),a.at(y)+n),b.at(y));
  };
  const shade=(view,group,offset,box)=>{
    const {w,h,n,data}=level(view.texture,view.mip),[x,y,bw,bh]=box??[0,0,w,h],inputs=[];
    let seed=1;
    for(const {resource:r} of group.entries){
      if(r.buffer){used(r.buffer);seed+=r.buffer.data[(r.offset??0)+offset+368];}
      if(!r.texture)continue;
      used(r.texture);
      for(let i=0;i<r.mips;i++)inputs.push(level(r.texture,r.mip+i).data);
    }
    for(let row=y;row<y+bh;row++)for(let i=(row*w+x)*n,stop=i+bw*n;i<stop;i++){
      let value=data[i]*3+seed+i;
      for(const src of inputs)value+=src[i%src.length]*5;
      data[i]=value;
    }
  };
  function createCommandEncoder(){
    const todo=[],later=f=>(...args)=>{todo.push(()=>f(...args));};
    // Like WebGPU, read the descriptors now: the host reuses them between rows.
    const image=(a,b,size)=>{const from={...a},to={...b};todo.push(()=>copy(from,to,size));};
    return {
      copyBufferToTexture:image,copyTextureToBuffer:image,copyTextureToTexture:image,
      copyBufferToBuffer:later((a,ao,b,bo,n)=>{used(a);used(b);b.data.set(a.data.subarray(ao,ao+n),bo);}),
      clearBuffer:later((b,at,n)=>{used(b);b.data.fill(0,at,at+n);}),
      beginRenderPass({colorAttachments:targets}){
        let group,offset=0,box;
        const fill=(a,value)=>{used(a.view.texture);level(a.view.texture,a.view.mip).data.fill(value);};
        todo.push(()=>{for(const a of targets)if(a.loadOp==='clear')fill(a,Math.round(a.clearValue[0]*255));});
        return {setVertexBuffer(){},setViewport(){},
          setPipeline(p){assert.ok(p,'a draw without a pipeline');},
          setBindGroup(_,g,offsets){group=g;offset=offsets?.[0]??0;},
          setScissorRect(...b){box=b;},
          draw(){const g=group,o=offset,b=box;todo.push(()=>{for(const a of targets)shade(a.view,g,o,b);});},
          end(){todo.push(()=>{for(const a of targets)if(a.storeOp==='discard')fill(a,0);});}};
      },
      finish:()=>todo,
    };
  }
  const makePipeline=()=>({getBindGroupLayout:()=>({})});
  return {live,made,createCommandEncoder,features:new Set(),
    limits:{maxStorageBufferBindingSize:128<<20,maxTextureDimension3D:2048,maxTextureArrayLayers:256},
    createBuffer({size}){
      const data=new Uint8Array(size);
      return own({size,data,mapAsync:async()=>{},getMappedRange:()=>data.buffer,unmap(){}});
    },
    createTexture({size,format,mipLevelCount=1}){
      made.textures++;
      const t=own({size,format,levels:[]});
      t.createView=({baseMipLevel=0,mipLevelCount:mips=mipLevelCount}={})=>({texture:t,mip:baseMipLevel,mips});
      return t;
    },
    createBindGroup({entries}){made.groups++;return {entries};},
    createSampler:d=>({...d}),createBindGroupLayout:()=>({}),createPipelineLayout:()=>({}),
    createShaderModule:({code})=>({code,getCompilationInfo:async()=>({messages:[]})}),
    createRenderPipeline:makePipeline,createRenderPipelineAsync:async()=>makePipeline(),
    pushErrorScope(){},popErrorScope:async()=>null,
    queue:{writeBuffer(b,at,data){used(b);b.data.set(data,at);},onSubmittedWorkDone:async()=>{},
      submit(list){made.submits++;for(const todo of list)for(const f of todo)f();}},
  };
}
// deepEqual needs over 20 s to describe two different 32 KiB images.
const sameBytes=(a,b,why)=>assert.ok(Buffer.from(a).equals(Buffer.from(b)),why);
function random(seed){
  return n=>{
    seed=seed+0x6d2b79f5|0;
    let t=Math.imul(seed^seed>>>15,1|seed);
    t^=t+Math.imul(t^t>>>7,61|t);
    return ((t^t>>>14)>>>0)%n;
  };
}

// ---- Phase 1C: deferred pipelines -----------------------------------------

function opfs(){
  const files=new Map();
  const file=()=>{
    let data=new Uint8Array(0);
    const resize=n=>{const next=new Uint8Array(n);next.set(data.subarray(0,n));data=next;};
    return {get text(){return Buffer.from(data).toString();},set text(s){data=new Uint8Array(Buffer.from(s));},
      getFile:async()=>({text:async()=>Buffer.from(data).toString()}),
      createSyncAccessHandle:async()=>({getSize:()=>data.length,truncate:resize,flush(){},close(){},
        read(b,{at}){const part=data.subarray(at,at+b.length);b.set(part);return part.length;},
        write(b,{at}){if(at+b.length>data.length)resize(at+b.length);data.set(b,at);return b.length;}})};
  };
  const open=(name,create,make)=>{
    if(!files.has(name)){if(!create)throw Error('NotFoundError');files.set(name,make());}
    return files.get(name);
  };
  return {files,getDirectoryHandle:async(name,{create})=>open(name,create,opfs),
    getFileHandle:async(name,{create})=>open(name,create,file)};
}
const manifestFile=root=>root.files.get('tabphone-v6-pipeline-cache').files.get('validated.txt');
const settled=async p=>{
  let done=false;
  p.then(()=>{done=true;},()=>{done=true;});
  for(let i=0;i<50;i++)await null;
  return done;
};
// One browser session: a device whose compiles finish only when told to.
async function session(root,{vendor='apple',prewarm=false,on=true}={}){
  const gpu=softGpu(),compiles=[],log=[],profile={},ram=new Uint8Array(65536);
  if(vendor)gpu.adapterInfo={vendor,architecture:'metal-3'};
  gpu.createRenderPipelineAsync=()=>new Promise((resolve,reject)=>compiles.push({
    finish(){const p=softGpu().createRenderPipeline();resolve(p);return p;},reject}));
  const cache=await openOpfsPipelineCache({gpu,compilerBytes:new Uint8Array(8),opfsRoot:root,prewarm,manifest:on});
  if(cache)setPipelineCache(gpu,cache);
  const memory={id:1,device:{profile,asyncPipelines:on},validate(){},
    read:async(at,n)=>ram.slice(at,at+n),write:async(at,b)=>ram.set(b,at)};
  const cmd=new MetalCommands(gpu,memory,s=>log.push(s),compiler());
  cmd.objects.set(base+1,{kind:'library',size:4,next:4,bytes:new Uint8Array(4)});
  await cmd.control(sharedBuffer(base+2,4096,4096));
  await cmd.control(texture(base+3));
  const create=(id,mask)=>cmd.control(pathPipeline(base+id,base+1,mask),1);
  const draw=id=>cmd.execute(join(renderPass({id:base+3}),op(4096,base+id),
    op(4097,base+2,0,1),op(4097,base+2,1024,2),op(4102,3,0,6),end));
  return {gpu,cache,cmd,log,profile,compiles,create,draw};
}

test('A pipeline this browser accepted before is answered at once, and its first draw waits for it',async()=>{
  const root=opfs();
  const first=await session(root);
  const unknown=first.create(10);
  assert.equal(await settled(unknown),false,'an unknown pipeline holds its reply until it is validated');
  first.compiles[0].finish();
  assert.equal(u32(await unknown,68),0);
  assert.deepEqual([first.profile.asyncPipeSyncMisses,first.profile.asyncPipeDeferHits],[1,undefined]);
  first.cache.close();

  const next=await session(root);
  const reply=next.create(10);
  assert.equal(await settled(reply),true,'the relay is free while the browser compiles');
  assert.equal(u32(await reply,68),0);
  const pipe=next.cmd.objects.get(base+10);
  assert.equal(pipe.pipeline,null);
  assert.ok(pipe.deferred.pending instanceof Promise);
  const drawing=next.draw(10);
  assert.equal(await settled(drawing),false,'a draw never runs without its pipeline');
  assert.equal(next.gpu.made.submits,0);
  await new Promise(r=>setTimeout(r,5));
  const handle=next.compiles[0].finish();
  await drawing;
  assert.equal(next.gpu.made.submits,1);
  assert.equal(pipe.pipeline,handle);
  await next.draw(10);
  const {asyncPipeDeferHits,asyncPipeDrawWaits,asyncPipeDrawWaitMs,asyncPipeSyncMisses}=next.profile;
  assert.deepEqual([asyncPipeDeferHits,asyncPipeDrawWaits,asyncPipeSyncMisses],[1,1,undefined]);
  assert.ok(asyncPipeDrawWaitMs>=4);

  // One that finishes before its first draw costs that draw nothing.
  const again=await session(root);
  await again.create(10);
  again.compiles[0].finish();
  await new Promise(setImmediate);
  await again.draw(10);
  assert.equal(again.profile.asyncPipeDrawWaits,undefined);
});

test('Unknown pipelines report WGSL and validation errors in the reply',async()=>{
  const s=await session(opfs());
  s.gpu.createShaderModule=()=>({getCompilationInfo:async()=>({messages:[{type:'error',lineNum:3,message:'bad guest shader'}]})});
  let reply=s.create(10);
  await settled(reply);s.compiles[0].reject(Error('compile failed'));
  assert.equal(u32(await reply,68),1);
  assert.match(s.log.at(-1),/Pipeline rejected: .*WGSL 3 bad guest shader/);
  s.gpu.popErrorScope=async()=>({message:'invalid layout'});
  reply=s.create(11);
  await settled(reply);s.compiles[1].finish();
  assert.equal(u32(await reply,68),1);
  assert.equal(s.cmd.objects.has(base+10)||s.cmd.objects.has(base+11),false);
  assert.equal(s.cache.stats().validated,0);
  assert.equal(s.profile.asyncPipeDeferHits,undefined);
});

test('A deferred pipeline that fails after all rejects its draws and is validated again next time',async()=>{
  const root=opfs(),first=await session(root),made=first.create(10);
  await settled(made);first.compiles[0].finish();await made;first.cache.close();
  const s=await session(root);
  await s.create(10);
  s.compiles[0].reject(Error('driver update'));
  await assert.rejects(s.draw(10),/driver update/);
  await assert.rejects(s.draw(10),/driver update/,'and it keeps failing');
  assert.equal(s.gpu.made.submits,0);
  assert.ok(s.log.some(l=>/Pipeline rejected: path_blit_vert_lph.*driver update/.test(l)));
  assert.equal(s.cache.stats().validated,0);
  const reply=s.create(11);
  assert.equal(await settled(reply),false,'the next one is unknown, so the guest hears about errors');
  s.compiles[1].reject(Error('driver update'));
  assert.equal(u32(await reply,68),1);
});

test('The validated manifest belongs to one adapter and browser, and survives a torn file',async()=>{
  const root=opfs(),deferred=async options=>{
    const s=await session(root,options),reply=s.create(10),now=await settled(reply);
    s.compiles[0]?.finish();await reply;s.cache?.close();
    return now;
  };
  assert.equal(await deferred(),false);
  assert.match(manifestFile(root).text,/^\[\["apple","metal-3",null,null\],"","Node.js.*\]\n[0-9a-f:]+$/);
  assert.equal(await deferred(),true);
  assert.equal(await deferred({vendor:'nvidia'}),false,'another GPU starts over');
  assert.equal(await deferred(),false,'and replaces the file');
  assert.equal(await deferred(),true);
  const agent=Object.getOwnPropertyDescriptor(globalThis,'navigator');
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:'Next browser'}});
  try{assert.equal(await deferred(),false,'another browser build starts over');}
  finally{Object.defineProperty(globalThis,'navigator',agent);}
  assert.equal(await deferred(),false);
  manifestFile(root).text=manifestFile(root).text.slice(0,-3);
  assert.equal(await deferred(),false,'half a hash matches nothing');
  const saved=manifestFile(root).text;
  assert.equal(await deferred({vendor:null}),false,'an adapter without a name is never trusted later');
  assert.equal(manifestFile(root).text,saved);
  assert.equal(await deferred({on:false}),false);
  assert.equal(manifestFile(root).text,saved,'LAB_ASYNC_PIPELINE=0 leaves it alone');

  // Without OPFS or an adapter name it still works within the session.
  const s=await session({getDirectoryHandle:async()=>{throw Error('denied');}},{vendor:null}),made=s.create(10);
  await settled(made);s.compiles[0].finish();await made;
  assert.equal(s.cache.stats().validated,1);
  s.cache.forget('something else');
  assert.equal(s.cache.stats().validated,1);
});

test('A deferred pipeline shares the prewarm that is already compiling it',async()=>{
  const root=opfs(),first=await session(root),made=first.create(10);
  await settled(made);first.compiles[0].finish();await made;first.cache.close();
  const s=await session(root,{prewarm:true});
  await s.create(10);
  assert.equal(s.compiles.length,1,'no second compile');
  assert.equal(s.profile.asyncPipeDeferHits,1);
  const drawing=s.draw(10);
  assert.equal(await settled(drawing),false);
  s.compiles[0].finish();
  await drawing;
  assert.equal(s.cache.stats().inflightHits,1);
});

// ---- Phase 3C: bind group and texture reuse -------------------------------

// Guest RAM with physical pages in random runs, and the Metal client on top.
// The plain client takes no shortcut: every texture is new, every upload full.
const pages=200;
function machine(fast,seed){
  const next=random(seed),wasm=new WebAssembly.Memory({initial:32,maximum:32,shared:true});
  const ram=new Uint8Array(wasm.buffer),evict=new Int32Array(new SharedArrayBuffer(4));
  const spare=Array.from({length:511-pages},(_,i)=>pages+1+i),frames=new Uint32Array(pages);
  let order=[];
  for(let p=0;p<pages;){const n=Math.min(pages-p,1+next(40));order.push([p,n]);p+=n;}
  order=order.map(r=>[next(1<<30),r]).sort((a,b)=>a[0]-b[0]).map(r=>r[1]);
  let frame=1;
  for(const [p,n] of order)for(let i=0;i<n;i++)frames[p+i]=frame++;
  const each=(at,n,f)=>{
    for(let done=0;done<n;){
      const pos=at+done,take=Math.min(n-done,page-pos%page);
      const from=frames[pos>>>12]*page+pos%page;
      f(ram.subarray(from,from+take),done);
      done+=take;
    }
  };
  const read=(at,n)=>{const out=new Uint8Array(n);each(at,n,(part,i)=>out.set(part,i));return out;};
  const write=(at,b)=>each(at,b.length,(part,i)=>part.set(b.subarray(i,i+part.length)));
  // Swap a page out and back in somewhere else, as the guest kernel may.
  const move=p=>{
    const to=spare.shift(),from=frames[p];
    ram.copyWithin(to*page,from*page,(from+1)*page);
    ram.fill(0xdb,from*page,(from+1)*page);
    frames[p]=to;spare.push(from);
    Atomics.add(evict,0,1);
  };
  const gpu=softGpu(),profile={};
  const link=new MetalLink({profile},()=>{});
  link.post=async(code,n,id,at)=>code===12?new Uint8Array(frames.slice(at/page,at/page+n).buffer):read(at,n);
  if(fast){
    link.enableDirectRam();link.attachDirectRam(wasm.buffer,evict,wasm);link.directVerified=true;
    assert.ok(link._simdPages,'this Node has no WebAssembly SIMD');
  }
  const memory={id:1,link:fast?link:undefined,device:{profile},validate(){},
    read:async(at,n)=>read(at,n),write:async(at,b)=>write(at,b)};
  const cmd=new MetalCommands(gpu,memory,()=>{},compiler());
  cmd.objects.set(base+1,{kind:'library',size:4,next:4,bytes:new Uint8Array(4)});
  if(!fast)cmd.parkTexture=()=>false;
  return {fast,ram,read,write,move,gpu,link,cmd,profile,
    async control(m){
      await cmd.control(m,1);
      const b=cmd.objects.get(u64(m,16));
      if(!fast&&b?.kind==='buffer')b._shadowBypass=Infinity;
    }};
}
const [params,source,shared,output]=[2,3,4,5].map(n=>base+n),smooth=base+6;
const layers=new Map([[70,base+70],[80,base+80],[115,base+115]]);
const layout={[params]:[1,16],[source]:[17,32],[shared]:[49,40],[output]:[89,100]}; // first page, pages
async function prepare(m){
  for(const [id,[at,n]] of Object.entries(layout))await m.control(sharedBuffer(Number(id),at*page,n*page));
  await m.control(sampler(smooth));
  for(const [fmt,id] of layers)await m.control(layerPipeline(id,base+1,fmt));
}
const layer=(fmt,from,matrix,...state)=>join(op(4096,layers.get(fmt)),op(4097,params,0,1),op(4097,params,matrix,2),
  op(4099,from,3),op(4163,0,1,smooth),...state,op(4102,3,0,6));

test('Offscreen targets that the guest re-creates every frame keep their bind groups',async()=>{
  // Home cross-drag as captured: about 120 bind group lookups per frame, 12 of
  // them on textures that were destroyed and re-created since the last frame.
  const run=async fast=>{
    const m=machine(fast,1),screen=base+300,targets=Array.from({length:12},(_,i)=>base+400+i);
    await prepare(m);
    await m.control(texture(screen));
    let warm;
    for(let frame=0;frame<30;frame++){
      if(frame===2)warm={...m.profile,...m.gpu.made};
      m.write(layout[params][0]*page+4096,Uint8Array.of(frame));
      for(const [i,id] of targets.entries())await m.control(texture(id,{w:16+16*(i%3),place:i*65536}));
      await m.cmd.execute(join(...targets.map(id=>join(renderPass({id}),layer(80,screen,4096),end)),
        renderPass({id:screen,load:1}),...targets.flatMap(id=>Array(9).fill(layer(80,id,4096))),end,
        blits,readback(screen,output,0,256,16,16),end));
      for(const id of targets)await m.control(destroy(id));
    }
    const {bindGroupCacheHits:hits,bindGroupCacheMisses:misses,bgMissTexture=0}=m.profile;
    return {m,rate:(hits-warm.bindGroupCacheHits)/(hits-warm.bindGroupCacheHits+misses-warm.bindGroupCacheMisses),
      misses:misses-warm.bindGroupCacheMisses,textureMisses:bgMissTexture-warm.bgMissTexture,
      textures:m.gpu.made.textures-warm.textures,groups:m.gpu.made.groups-warm.groups,pixels:m.read(layout[output][0]*page,4096)};
  };
  const fast=await run(true),plain=await run(false);
  sameBytes(fast.pixels,plain.pixels);
  assert.deepEqual([plain.textures,plain.misses,plain.textureMisses],[12*28,12*28,12*28],'one miss per new texture');
  assert.ok(plain.rate>0.89&&plain.rate<0.91,'the captured hit rate, '+plain.rate);
  assert.deepEqual([fast.rate,fast.misses,fast.textures,fast.groups],[1,0,0,0]);
  assert.equal(fast.m.profile.staleClears,undefined,'a target that starts with a clear needs no reset');
  fast.m.cmd.close();
  assert.equal(fast.m.gpu.live.size,0,'nothing outlives the client');
});

test('Bind group misses name the first thing that changed',()=>{
  const gpu=softGpu(),profile={};
  const view=(t,mip)=>gpuView({handle:t,format:t.format,mips:2,allocation:{format:t.format,mips:2}},mip,1);
  const make=()=>gpu.createTexture({size:[4,4,1],format:'bgra8unorm',mipLevelCount:2});
  const slab={},other={},layoutA={},layoutB={},a=make(),b=make(),linear={},nearest={},table={};
  const bind=(uniforms,bgl,size,...resources)=>{
    const before={...profile};
    const group=cachedDynamicBindGroup(gpu,bgl,uniforms,size,
      [{binding:0,resource:{buffer:uniforms}},...resources.map((resource,i)=>({binding:i+1,resource}))],profile);
    return [group,Object.keys(profile).filter(k=>profile[k]!==before[k]).join()];
  };
  const miss=reason=>'bindGroupCacheMisses,'+reason;
  const [first,why]=bind(slab,layoutA,512,view(a,0),linear);
  assert.equal(why,miss('bgMissUniform'));
  assert.deepEqual(bind(slab,layoutA,512,view(a,0),linear),[first,'bindGroupCacheHits']);
  for(const [args,reason] of [
    [[slab,layoutB,512,view(a,0),linear],'bgMissLayout'],
    [[slab,layoutA,768,view(a,0),linear],'bgMissSize'],
    [[slab,layoutA,512,view(b,0),linear],'bgMissTexture'],
    [[slab,layoutA,512,view(a,1),linear],'bgMissView'],
    [[slab,layoutA,512,view(a,0),nearest],'bgMissSampler'],
    [[slab,layoutA,512,view(b,0),nearest],'bgMissResource'],
    [[slab,layoutA,512,view(a,0),{buffer:table}],'bgMissResource'],
    [[other,layoutA,512,view(a,0),linear],'bgMissUniform'],
  ]){
    const [group,seen]=bind(...args);
    assert.ok(seen===miss(reason)||seen===reason+',bindGroupCacheMisses'||
      seen.split(',').sort().join()===miss(reason).split(',').sort().join(),reason+' was '+seen);
    assert.deepEqual(bind(...args),[group,'bindGroupCacheHits']);
  }
  const reasons=Object.entries(profile).filter(([k])=>k.startsWith('bgMiss')).reduce((n,[,x])=>n+x,0);
  assert.equal(reasons,profile.bindGroupCacheMisses);
});

test('Equal guest samplers share one GPUSampler, and different ones do not',async()=>{
  const m=machine(true,2);
  for(const [id,address] of [[10,0],[11,0],[12,2]])await m.control(sampler(base+id,address));
  const [a,b,c]=[10,11,12].map(id=>m.cmd.objects.get(base+id));
  assert.equal(a.state,b.state);
  assert.notEqual(a.state,c.state);
  assert.notEqual(a,b,'each guest object keeps its own life');
});

test('Layers share bind groups whatever number of extra colors they take',async()=>{
  const m=machine(true,8),from=base+300,target=base+301;
  await prepare(m);
  for(const id of [from,target])await m.control(texture(id));
  for(let colors=0;colors<4;colors++){
    await m.control(layerPipeline(base+90+colors,base+1,80,colors));
    await m.cmd.execute(join(renderPass({id:target}),op(4096,base+90+colors),op(4097,params,0,1),op(4097,params,4096,2),
      op(4098,params,8192,4),op(4099,from,3),op(4163,0,1,smooth),op(4102,3,0,6),end));
    assert.equal(m.cmd.objects.get(base+90+colors).colorBytes,8*colors);
  }
  assert.deepEqual([m.gpu.made.groups,m.profile.bindGroupCacheMisses,m.profile.bindGroupCacheHits],[1,1,3]);
});

test('Texture reuse keeps to the same shape, a bounded pool and the lifetime of its client',async()=>{
  const m=machine(true,3),{live}=m.gpu;
  const make=async(id,shape)=>{await m.control(texture(base+id,shape));return m.cmd.objects.get(base+id).handle;};
  const drop=id=>m.control(destroy(base+id));
  const first=await make(10,{place:4096}),second=await make(11,{place:8192});
  const view=gpuView(m.cmd.objects.get(base+10));
  await drop(11);await drop(10);
  for(const shape of [{w:32},{h:32},{fmt:70},{mips:2}]){
    const other=await make(12,{place:4096,...shape});
    assert.ok(other!==first&&other!==second,'a resize or a new format gets a new texture');
    await drop(12);
  }
  assert.equal(await make(12,{place:4096}),first,'the same heap offset gets its old texture');
  assert.equal(gpuView(m.cmd.objects.get(base+12)),view,'with its views');
  assert.equal(await make(13,{place:99}),second,'any texture of that shape beats a new one');
  // A view keeps the allocation alive after its parent is gone.
  await m.control(message(535,72,base+14,v=>{word(v,24,base+12);set(v,40,80);}));
  await drop(12);
  const third=await make(15,{place:4096});
  assert.notEqual(third,first);
  await drop(14);
  assert.equal(await make(16,{place:4096}),first);

  for(let i=0;i<200;i++)await make(100+i,{w:8});
  for(let i=0;i<200;i++)await drop(100+i);
  assert.ok(m.cmd._parked.size<=128);
  for(let i=0;i<8;i++)await make(100+i,{w:2048,h:1024,place:i});
  for(let i=0;i<8;i++)await drop(100+i);
  assert.ok(m.cmd._parkedBytes<=96<<20);
  await make(110,{w:4096,h:4096});await drop(110);
  assert.ok([...m.cmd._parked].every(e=>e.bytes<=32<<20),'huge textures are not kept');
  assert.equal([...m.cmd._parked].reduce((n,e)=>n+e.bytes,0),m.cmd._parkedBytes);
  assert.ok([...m.cmd._parked].every(e=>live.has(e.handle)));
  m.cmd.close();
  assert.equal(live.size,0);
});

test('A reused texture never shows old pixels, also after a rejected or a split command buffer',async()=>{
  const m=machine(true,4),id=base+300,out=layout[output][0]*page;
  await prepare(m);
  const again=async()=>{
    // Leave every byte dirty in the texture that the next one takes over.
    await m.control(destroy(id));
    await m.control(texture(id));
    await m.cmd.execute(join(renderPass({id,clear:1}),end));
    await m.control(destroy(id));
    await m.control(texture(id));
    assert.equal(m.cmd.objects.get(id).allocation.stale,1);
  };
  const pixels=async()=>{
    await m.cmd.execute(join(blits,readback(id,output,0,256,16,16),end));
    return Array.from({length:16},(_,y)=>Buffer.from(m.read(out+y*256,64)).toString('hex')).join('');
  };
  const zero='00'.repeat(1024);
  m.write(layout[source][0]*page,new Uint8Array(4096).fill(0x77));
  await again();
  assert.equal(await pixels(),zero,'an unwritten texture reads as zeros, like a new one');
  await again();
  await m.cmd.execute(join(blits,upload(source,0,256,id,8,1),end));
  assert.equal(await pixels(),'77'.repeat(32)+'00'.repeat(1024-32),'a partial upload');
  await again();
  const clears=m.profile.staleClears;
  await m.cmd.execute(join(blits,upload(source,0,256,id,16,16),end));
  assert.equal(await pixels(),'77'.repeat(1024));
  assert.equal(m.profile.staleClears,clears,'a full upload needs no reset');

  await again();
  await assert.rejects(m.cmd.execute(join(blits,upload(source,0,256,id,8,1),op(999),end)),/unsupported blit/);
  assert.equal(m.cmd.objects.get(id).allocation.stale,1);
  assert.equal(await pixels(),zero,'a rejected buffer changes nothing');

  // The first half is submitted, and then waits for an event.
  await again();
  const [ready,go]=[base+20,base+21];
  await m.control(sharedEvent(ready));await m.control(sharedEvent(go));
  const buffer=join(blits,upload(source,0,256,id,8,1),end,op(5,ready,1),op(6,go,1),blits,readback(id,output,0,256,16,16),end);
  const wait=await m.cmd.execute(buffer).then(()=>assert.fail('no wait'),e=>e);
  assert.equal(wait.signals.get(ready),1n);
  m.cmd.objects.get(go).value=1n;
  await m.cmd.execute(buffer.subarray(wait.offset));
  assert.equal(await pixels(),'77'.repeat(32)+'00'.repeat(1024-32),'the second half sees the first');
});

test('A linear texture skips its upload only while it still matches its buffer',async()=>{
  const m=machine(true,5),id=base+300,alias=base+301,at=layout[shared][0]*page,image=n=>new Uint8Array(32768).map((_,i)=>i*n);
  await prepare(m);
  const make=(id,linear=true)=>m.control(linear?linearTexture(id,shared,0,128,64):texture(id,{w:128,h:64}));
  const check=async(id,want,skipped,why)=>{
    const before=m.profile.linearSyncSkipped??0;
    await m.cmd.execute(join(blits,readback(id,output,0,512,128,64),end));
    sameBytes(m.read(layout[output][0]*page,32768),want,why);
    assert.equal((m.profile.linearSyncSkipped??0)-before,skipped,why);
  };
  m.write(at,image(7));
  await make(id);
  await m.cmd.execute(join(renderPass({id,load:1,store:0}),end));
  m.write(at,image(7));
  await check(id,image(7),0,'a pass discarded the pixels, and the guest drew the same ones again');
  await check(id,image(7),1,'nothing changed');
  await m.control(destroy(id));await make(id);
  await check(id,image(7),1,'nor did it for a new texture in the same place');
  await make(alias);
  await check(alias,image(7),0);
  m.write(at,image(5));
  await check(alias,image(5),0);
  await check(id,image(5),0,'another texture already uploaded the change to the buffer');
  await m.control(destroy(alias));await m.control(destroy(id));
  for(let i=0;i<2;i++){
    await make(base+310+i,false);
    await m.cmd.execute(join(blits,upload(source,0,512,base+310+i,128,64),end));
  }
  for(let i=0;i<2;i++)await m.control(destroy(base+310+i));
  await make(id);
  await check(id,image(5),0,'a private texture used the memory in between');
});

test('Texture reuse, linear sync and batched diffs give the same pixels as fresh textures and full uploads',async()=>{
  const seed=26,fast=machine(true,seed),plain=machine(false,seed),both=[fast,plain];
  for(const m of both)await prepare(m);
  const next=random(seed),pick=list=>list[next(list.length)];
  const shapes=[{fmt:80,w:128,h:64},{fmt:80,w:64,h:64,mips:3},{fmt:70,w:64,h:32},{fmt:1,w:64,h:64},{fmt:115,w:32,h:32},
    {linear:true,fmt:80,w:128,h:64},{linear:true,fmt:80,w:128,h:64}];
  const size={1:1,70:4,80:4,115:8},alive=new Map();
  let serial=1000,failed=0;
  // Page moves in the middle of an upload must not lose or tear a page either.
  const write=fast.gpu.queue.writeBuffer;
  let upset=0;
  fast.gpu.queue.writeBuffer=(...args)=>{
    if(upset&&!--upset)fast.move(17+next(72));
    write(...args);
  };
  for(let round=0;round<400;round++){
    for(let i=next(3);i>0;i--){
      const id=[params,source,source,shared][next(4)],[at,n]=layout[id];
      const change=new Uint8Array(1+next(pick([4,200,9000]))).map(()=>next(256));
      const to=at*page+next(n*page-change.length);
      for(const m of both)m.write(to,change);
    }
    if(!next(25))for(const m of both)m.move(1+next(88));
    for(const [id] of alive)if(!next(4)){
      for(const m of both)await m.control(destroy(id));
      alive.delete(id);
    }
    while(alive.size<6){
      const id=base+serial++,shape=pick(shapes);
      const create=shape.linear?linearTexture(id,shared,next(5)*32768,shape.w,shape.h):texture(id,{...shape,place:next(4)*65536});
      for(const m of both)await m.control(create);
      alive.set(id,{mips:1,...shape});
    }
    const ops=[],ids=[...alive.keys()],colors=ids.filter(id=>alive.get(id).fmt!==1);
    for(let i=1+next(5);i>0;i--){
      const id=pick(ids),t=alive.get(id),mip=next(t.mips),w=t.w>>mip,h=t.h>>mip,n=size[t.fmt];
      const kind=next(6);
      if(kind===0){
        const [x,y]=next(2)?[0,0]:[next(w),next(h)],pitch=pick([w*n,256*Math.ceil(w*n/256)]);
        const [pw,ph]=next(2)&&!x&&!y?[w,h]:[1+next(w-x),1+next(h-y)];
        ops.push(blits,upload(pick([source,shared]),next(64)*512,pitch,id,pw,ph,mip,x,y),end);
      }else if(kind===1){
        const other=ids.find(o=>o!==id&&alive.get(o).fmt===t.fmt&&alive.get(o).w===t.w);
        if(!other)continue;
        const cw=1+next(w),ch=1+next(h);
        ops.push(blits,next(2)?op(12295,other,id,0,0,0,0,1,1):
          op(12293,other,id,0,0,0,0,0,Math.min(cw,t.w),Math.min(ch,t.h),1,0,0,0,0,0),end);
      }else if(kind===2&&t.mips>1)ops.push(blits,op(12301,id),end);
      else if(kind===3)ops.push(blits,readback(id,output,next(8)*16384,256*Math.ceil(w*n/256),w,h,mip),end);
      else if(colors.length){
        const target=pick(colors),d=alive.get(target),level=next(d.mips),tw=d.w>>level,th=d.h>>level;
        const second=next(4)?[]:colors.filter(o=>o!==target&&alive.get(o).w===d.w&&alive.get(o).h===d.h).slice(0,1);
        ops.push(renderPass({id:target,load:next(3),store:next(5)?1:0,level,clear:next(2)},
          ...second.map(o=>({id:o,load:next(3),store:next(2)}))));
        for(let k=next(4);k>0;k--){
          const from=pick(ids.filter(o=>o!==target&&!second.includes(o)));
          const x=next(tw),y=next(th),box=next(2)?op(4101,x,y,1+next(tw-x),1+next(th-y)):op(4101,0,0,tw,th);
          ops.push(layer(d.fmt,from,256*next(200),box));
        }
        ops.push(end);
      }
    }
    if(!next(3))for(const id of ids){
      const t=alive.get(id);
      ops.push(blits,readback(id,output,ids.indexOf(id)*32768,512,t.w,t.h),end);
    }
    if(!next(15))ops.push(op(999));
    if(!next(12))upset=1+next(6);
    const results=[];
    for(const m of both)results.push(await m.cmd.execute(join(...ops)).then(()=>'ok',e=>e.message));
    assert.equal(results[0],results[1],'round '+round);
    if(results[0]!=='ok'){assert.match(results[0],/unsupported encoder 999/);failed++;}
    sameBytes(fast.read(page,188*page),plain.read(page,188*page),'round '+round);
  }
  const {profile,link:{directStats:stats}}=fast;
  const ran={failed,reused:profile.recycledTextures,resets:profile.staleClears,skippedSyncs:profile.linearSyncSkipped,
    bound:profile.bindGroupCacheHits,memo:stats.simdDiffReused,batched:stats.simdDiffCalls,moved:stats.evictions};
  for(const [what,n] of Object.entries(ran))assert.ok(n>=10,'too few '+what+': '+JSON.stringify(ran));
  for(const m of both){m.cmd.close();assert.equal(m.gpu.live.size,0);}
});

// ---- Phase 3C: batched shadow diffs ---------------------------------------

// The same guest buffer seen by the batched SIMD diff and, with no WebAssembly
// memory to import, by the scalar loop that compares page by page.
function diffLanes(frames,at,size){
  const memory=new WebAssembly.Memory({initial:32,maximum:32,shared:true});
  const ram=new Uint8Array(memory.buffer),evict=new Int32Array(new SharedArrayBuffer(4));
  const guest=pos=>frames[pos>>>12]*page+pos%page;
  return {ram,evict,guest,lanes:[memory,null].map(simd=>{
    const link=new MetalLink({},()=>{});
    link.enableDirectRam();link.attachDirectRam(memory.buffer,evict,simd);link.directVerified=true;
    link._pfnTable(1).set(frames);
    assert.equal(!!link._simdPages,!!simd);
    const cmd=new MetalCommands({},{id:1,link,device:{}},()=>{});
    const b={at,size,handle:new Uint8Array(size)};
    return {link,cmd,b,stats:link.directStats,async sync(start,len){
      const writes=[];
      assert.equal(await link.readBatchShadowDirect(1,[[at+start,len]],[[b,start]],cmd,(handle,to,src,from,n)=>{
        writes.push([to,n]);handle.set(src.subarray(from,from+n),to);
      },(i,data)=>{writes.push(['full',start,len]);b.handle.set(data,start);}),true);
      return writes;
    }};
  })};
}

test('A batched diff uploads exactly the ranges of a per-page diff',async()=>{
  const next=random(9);
  for(const at of [3*page,3*page+1024]){
    const size=180*page+2052;
    // Physical frames in runs of up to 50 pages, in a shuffled order.
    const frames=new Uint32Array(200);
    let runs=[];
    for(let p=0;p<200;){const n=Math.min(200-p,1+next(50));runs.push([next(1<<30),p,n]);p+=n;}
    let frame=1;
    for(const [,p,n] of runs.sort((a,b)=>a[0]-b[0]))for(let i=0;i<n;i++)frames[p+i]=frame++;
    const {ram,guest,lanes:[batched,scalar]}=diffLanes(frames,at,size);
    for(let i=0;i<ram.length;i++)ram[i]=i*31>>>3;
    for(let round=0;round<300;round++){
      for(let i=next(5);i>0;i--){
        // Aim at the first and last bytes of pages, words and SIMD lanes.
        const pos=Math.min(size-1,next(181)*page+pick([0,1,15,16,63,64,4092,4095,next(page)]));
        ram[guest(at+pos)]^=1<<next(8);
      }
      const start=pick([0,0,page*next(100),4*next(20000)]),len=Math.max(16384,Math.min(size-start,pick([size,4*next(180000)])))&~3;
      const a=await batched.sync(start,len),b=await scalar.sync(start,len);
      assert.deepEqual(a,b,'round '+round);
      for(let i=start;i<start+len;i+=1+next(37))assert.equal(batched.b.handle[i],ram[guest(at+i)]);
      const same=batched.link.tryCompareBufferShadow(1,at+start,batched.b._shadow??new Uint8Array(size),
        batched.b._shadowU32,start,len,batched.b._shadowArenaOff);
      if(batched.b._shadow)assert.equal(same,true);
      const flip=start+next(len);
      ram[guest(at+flip)]^=128;
      for(const {link,b:o} of [batched,scalar])if(o._shadow)
        assert.equal(link.tryCompareBufferShadow(1,at+start,o._shadow,o._shadowU32,start,len,o._shadowArenaOff),false);
      ram[guest(at+flip)]^=128;
    }
    const {simdDiffCalls:calls,simdDiffBytes:compared}=batched.stats;
    if(at%page===0)assert.ok(calls<compared/page/4,'at least 75% fewer calls than pages: '+calls+' for '+compared/page);
  }
  function pick(list){return list[next(list.length)];}
});

test('One call covers 32 pages, and one command buffer never compares a page twice',async()=>{
  for(const scattered of [false,true]){
    const frames=Uint32Array.from({length:70},(_,i)=>scattered?2*i+1:i+1);
    const {ram,guest,evict,lanes:[{link,b,stats,sync}]}=diffLanes(frames,page,64*page);
    const counts=()=>[stats.simdDiffCalls,stats.simdDiffHits,stats.simdDiffReused];
    assert.deepEqual(await sync(0,64*page),[[0,64*page]],'the first upload is complete');
    assert.deepEqual(counts(),[0,0,0]);
    assert.deepEqual(await sync(0,64*page),[]);
    assert.deepEqual(counts(),[2,scattered?64:2,0],'64 pages in two calls, counting physical runs');
    for(const p of [0,31,32,63])ram[guest(page+p*page+4095)]++;
    assert.deepEqual(await sync(0,64*page),[[0,page],[31*page,2*page],[63*page,page]]);

    // Inside one command buffer, equal pages are remembered and dirty ones are not.
    link.syncEpoch=7;
    ram[guest(page+5*page)]++;
    assert.deepEqual(await sync(0,64*page),[[5*page,page]]);
    let [calls,,reused]=counts();
    assert.deepEqual(await sync(0,64*page),[]);
    assert.deepEqual(counts().filter((_,i)=>i!==1),[calls+1,reused+63],'only page 5 again');
    assert.equal(link.tryCompareBufferShadow(1,page,b._shadow,b._shadowU32,0,64*page,b._shadowArenaOff,b._shadowSeen),true);
    assert.equal(stats.simdDiffCalls,calls+1);
    // A partial page is compared every time.
    await sync(0,63*page+2048);
    assert.equal(stats.simdDiffCalls,calls+2);

    link.syncEpoch=8;
    ram[guest(page+9*page)]++;
    assert.deepEqual(await sync(0,64*page),[[9*page,page]],'the next command buffer looks again');
    // A page the GPU wrote is not trusted, even if it was equal before.
    new MetalCommands({},{},()=>{})._invalidateShadowRange(b,3*page,4*page);
    assert.deepEqual(await sync(0,64*page),[[3*page,page]]);
    // Nor is anything once the guest kernel moved a page.
    Atomics.add(evict,0,1);
    link.post=async(code,n,id,at)=>new Uint8Array(frames.slice(at/page,at/page+n).buffer);
    [,,reused]=counts();
    ram[guest(page+20*page)]++;
    assert.deepEqual(await sync(0,64*page),[[20*page,page]]);
    assert.deepEqual([stats.simdDiffReused,link.syncEpoch],[reused,0]);
  }
});

test('When a page moves during a batch, the later spans still read the right bytes',async()=>{
  const first=layout[source][0],at=first*page,size=32*page;
  // Two small spans, then one that is compared with its shadow.
  const spans=[[at,64],[at+4*page,64],[at+8*page,6*page]];
  for(const shadowed of [false,true]){
    const m=machine(true,6),b={at,size,handle:new Uint8Array(size)};
    m.write(at,new Uint8Array(size).map((_,i)=>i*31>>>3));
    let moves=[first+4,first+9];
    const consume=(i,data)=>{
      b.handle.set(data,spans[i][0]-at);
      for(const p of moves)m.move(p);
      moves=[];
    };
    const write=(handle,to,src,from,n)=>handle.set(src.subarray(from,from+n),to);
    assert.equal(shadowed?
      await m.link.readBatchShadowDirect(1,spans,spans.map(([p])=>[b,p-at]),m.cmd,write,consume):
      await m.link.readBatchDirect(1,spans,consume),true);
    for(const [p,n] of spans)sameBytes(b.handle.subarray(p-at,p-at+n),m.read(p,n),'at page '+p/page);
    assert.equal(m.link.directStats.fallbacks,3);
  }
  // The relay moves at most 4 MiB at a time.
  const {link}=machine(true,7);
  link.post=async(code,n,id,from)=>{assert.ok(n<=4<<20);return new Uint8Array(n).fill(1+from/(4<<20));};
  const big=await link._readRelay(1,0,(8<<20)+3);
  assert.deepEqual([big.length,big[0],big[4<<20],big.at(-1)],[(8<<20)+3,1,2,3]);
});

// ---- Phase 2C: display waits ----------------------------------------------

const [work,second,listener,done,start,tail]=[1,2,3,10,11,12].map(n=>base+n);
async function relay(fast){
  const gpu=softGpu(),events=[],at=4<<20,ram=new Uint8Array(65536);
  const device=new VirtualMetal(gpu,build(48+1480,v=>{set(v,0,0x56444749,3);set(v,36,1480);}),()=>{});
  Object.assign(device,{submitBatch:true,profile:{},fastDisplayWake:fast});
  const {submit}=gpu.queue;
  gpu.queue.submit=list=>{events.push('submit');submit(list);};
  const link={close(){},read:(id,p,n)=>ram.slice(p-at,p-at+n),write:(id,p,b)=>ram.set(b,p-at),
    wake(slot,b){events.push('wake '+slot+' '+u32(b,0).toString(16)+' '+u64(b,48));}};
  const send=(code,sel,args,out=0,body=new Uint8Array(0),slot=1)=>device.packet(link,slot,join(build(176,v=>{
    set(v,0,0x4b4c4749,code);set(v,24,sel,args.length,out,body.length);word(v,48,...args);
  }),body)).then(r=>r&&r.bytes);
  await send(2,0,[]);
  await send(4,0x100,[],5);await send(4,0x101,[65536,16384],1);
  for(const [q,p] of [[work,0],[second,16384],[listener,32768]])
    assert.equal(u32(await send(4,0x103,[q,at+p,at+p+8192,4096,4096,0],1),0),0);
  const {commands}=device.clients.get(1),names=new Map();
  for(const id of [done,start,tail]){
    await commands.control(sharedEvent(id));
    names.set(id,u64(await send(5,0,[],1),48));
    assert.equal(u32(await send(6,0,[names.get(id),1,id,listener],1),0),0);
  }
  return {device,gpu,link,events,send,
    value:id=>commands.objects.get(id).value,
    // Hand several command buffers to the host with a single doorbell.
    submit(q,...streams){
      const p=q===work?0:16384,v=new DataView(ram.buffer,p);
      let end=Number(v.getBigUint64(0,true));
      for(const stream of streams){
        const n=40+stream.length;
        ram.set(join(build(40,h=>{set(h,0,768,n);word(h,8,1,q,77,stream.length);}),stream),p+256+end);
        end+=n;
      }
      word(v,0,end);
      return send(4,0,[at+p]);
    },
    wait:(id,value,ms=1000)=>send(9,0,[names.get(id),value,ms],0,undefined,3),
    present:(surface,wait,value,signal,to)=>send(11,0,[surface,0,0,wait?names.get(wait):0,value,1000,signal?names.get(signal):0,to],0,undefined,3),
    // Selector 0x105 with batched destroys in front, as the guest driver sends it.
    signal:(id,value,prefix=destroy(base+99))=>send(4,0x105,prefix?[prefix.length]:[],1,
      prefix?join(prefix,signalEvent(id,value)):signalEvent(id,value))};
}

test('A signal behind batched destroys wakes the queue and the display that wait for it',async()=>{
  for(const fast of [false,true]){
    const r=await relay(fast);
    await r.submit(work,join(op(6,start,1),op(5,done,5)));
    assert.equal(await r.wait(done,5),null);
    assert.equal(u32(await r.signal(start,1),0),0);
    assert.equal(r.value(start),1n);
    if(fast){
      assert.deepEqual(r.events,['submit','wake 3 0 5']);
      continue;
    }
    // Before the fix only the 10 ms ticks run, and they resume no queue.
    for(let i=0;i<5;i++)await r.device.poll(r.link);
    assert.deepEqual(r.events,[]);
    r.device.displayWaits.get(3).until=0;
    await r.device.poll(r.link);
    assert.deepEqual(r.events,['wake 3 e00002d6 0'],'the 1000 ms stall');
    assert.equal(r.device.profile.displayWaitTimeouts,1);
  }
  // An unbatched signal always worked, and malformed prefixes stay harmless.
  const r=await relay(true);
  await r.submit(work,join(op(6,start,1),op(5,done,5)));
  await r.wait(done,5);
  for(const prefix of [new Uint8Array(24),destroy(2*base+1)])assert.notEqual(u32(await r.signal(start,1,prefix),0),0);
  assert.notEqual(u32(await r.send(4,0x105,[2**40],1,signalEvent(start,1)),0),0);
  assert.deepEqual(r.events,[]);
  await r.signal(start,1,null);
  assert.deepEqual(r.events,['submit','wake 3 0 5']);
});

test('A finished frame is presented before the rest of the queue runs, and never early',async()=>{
  const stream=[op(5,done,5),op(5,tail,1),op(5,tail,2)];
  for(const fast of [false,true]){
    const r=await relay(fast);
    await r.wait(done,5);
    await r.submit(work,...stream);
    assert.deepEqual(r.events,fast?['submit','wake 3 0 5','submit','submit']:['submit','submit','submit','wake 3 0 5']);
    assert.equal(r.device.profile.displayFastWakes,fast?1:undefined);

    // Wait, present and signal in one call. The other queue waits for the signal.
    r.events.length=0;
    r.device.display={sequence:1,commit(){},present(s){r.events.push('present '+s);return s!==9;}};
    await r.submit(second,join(op(6,start,3),op(5,tail,9)));
    assert.equal(await r.present(7,done,6,start,3),null);
    await r.submit(work,op(5,done,6),op(5,tail,3));
    assert.deepEqual(r.events,fast?['submit','present 7','wake 3 0 3','submit','submit']:
      ['submit','submit','present 7','wake 3 0 3','submit']);
    assert.deepEqual([r.value(start),r.value(tail)],[3n,9n]);

    // A lower value or a timeout never counts as the event.
    r.events.length=0;
    await r.wait(done,8);
    await r.submit(work,op(5,done,7),op(5,tail,10));
    assert.deepEqual(r.events,['submit','submit']);
    r.device.displayWaits.get(3).until=0;
    assert.equal(await r.device.wakeDisplays(r.link,false),false);
    assert.equal(r.device.displayWaits.size,1,'only the regular poll may give up');
    await r.device.poll(r.link);
    assert.deepEqual(r.events.slice(2),['wake 3 e00002d6 7']);

    assert.equal(u32(await r.present(9,null,0,null,0),0),0xe00002c7);
    assert.equal(r.device.profile.unstagedPresents,1);
    assert.equal(r.device.displayWaits.size,0);
  }
});

// ---- Phase 2C: vsync present ----------------------------------------------

function screen(t,vsync){
  t.mock.timers.enable({apis:['setTimeout']});
  let callbacks=[];
  globalThis.requestAnimationFrame=f=>callbacks.push(f);
  t.after(()=>{delete globalThis.requestAnimationFrame;});
  const drawn=[],shown=[],gpu={createTexture:()=>({createView(){},destroy(){}}),createBindGroup:()=>'software',
    createCommandEncoder:()=>({beginRenderPass:()=>({setPipeline(){},draw(){},end(){},setBindGroup(_,bind){drawn.push(bind);}}),finish(){}}),
    queue:{submit(){},writeTexture(){}}};
  const display=new MetalDisplay(2,2,frame=>{
    // As in session.mjs: pixel frames are drawn over the same canvas.
    if(!frame.directGpu)display.showSoftware(frame);
    shown.push(frame.swap);
  });
  display.vsync=vsync;
  display.offscreen={gpu,ctx:{getCurrentTexture:()=>({createView(){}})},pipeline:{getBindGroupLayout(){}},lastTex:null};
  return {display,drawn,shown,
    present(surface){
      display.gpuFrames.set(surface,{w:2,h:2,format:'bgra8unorm',slot:{tex:{destroy(){}},bind:surface,format:'bgra8unorm'}});
      return display.present(surface);
    },
    refresh(){const now=callbacks;callbacks=[];for(const f of now)f();},
    get requested(){return callbacks.length;}};
}

test('LAB_VSYNC_PRESENT shows each frame on the next refresh and drops none',async t=>{
  const s=screen(t,true);
  assert.equal(s.present(1),true,'the guest never waits for the refresh');
  assert.deepEqual([s.drawn,s.shown],[[],[]]);
  s.refresh();
  assert.deepEqual([s.drawn,s.shown],[[1],[1]]);
  s.refresh();
  assert.deepEqual(s.drawn,[1],'one frame, one draw');
  // Two frames within one refresh: the older goes out early, the newer waits.
  s.present(2);s.present(3);
  assert.deepEqual([s.drawn,s.shown],[[1,2],[1,2]]);
  s.refresh();
  assert.deepEqual([s.drawn,s.shown],[[1,2,3],[1,2,3]]);
  // A callback left over from an older frame doesn't rush the next one.
  s.present(4);t.mock.timers.tick(49);s.refresh();
  s.present(5);t.mock.timers.tick(1);
  assert.deepEqual(s.drawn,[1,2,3,4]);
  // Hidden tabs get no refresh. A timer shows the frame instead.
  t.mock.timers.tick(49);
  assert.deepEqual(s.drawn,[1,2,3,4,5]);
  s.present(6);
  assert.equal(s.display.present(0),false);
  await s.display.flush();
  assert.deepEqual([s.drawn.at(-1),s.shown],[6,[1,2,3,4,5,6]],'flush and checkpoints include the held frame');
});

test('A held frame keeps its place before software and asynchronous frames',async t=>{
  const s=screen(t,true),software=swap=>({type:'frame',w:2,h:2,swap,pixels:new ArrayBuffer(16)});
  s.present(1);
  s.display.showSoftware(software());
  assert.deepEqual([s.drawn,s.shown],[[1,'software'],[1]]);
  // A frame still being read back holds up the ones behind it.
  let ready;
  const pixels=new ArrayBuffer(16),promise=new Promise(r=>{ready=r;});
  s.present(2);
  s.display.pending.set(9,{w:2,h:2,ready:false,pixels,promise});
  assert.equal(s.display.present(9),true);
  s.present(4);s.present(5);
  assert.deepEqual(s.shown,[1]);
  ready();
  await s.display.flush();
  assert.deepEqual(s.drawn,[1,'software',2,'software',4,5]);
  assert.deepEqual(s.shown,[1,2,3,4,5],'one SwapEnd per accepted frame, in order');
  assert.equal(s.display.pendingPresents,0);
});

test('Without LAB_VSYNC_PRESENT every frame is drawn inside present()',t=>{
  const s=screen(t,false);
  for(const surface of [1,2,3]){
    s.present(surface);
    assert.equal(s.drawn.at(-1),surface);
  }
  assert.deepEqual([s.shown,s.requested,s.display.held],[[1,2,3],0,null]);
});

test('The three flags are off by default and reach the host from the environment',t=>{
  const server=readFileSync(new URL('./server.mjs',import.meta.url),'utf8');
  const record=build(48+1480,v=>{set(v,0,0x56444749,3);set(v,36,1480);});
  const flags=()=>{
    const {asyncPipelines,fastDisplayWake}=new VirtualMetal(softGpu(),record,()=>{});
    return [asyncPipelines,fastDisplayWake,new MetalDisplay(2,2,()=>{}).vsync];
  };
  globalThis.requestAnimationFrame=()=>{};
  t.after(()=>{delete globalThis.requestAnimationFrame;});
  assert.deepEqual(flags(),[false,false,false]);
  for(const name of ['LAB_ASYNC_PIPELINE','LAB_FAST_DISPLAY_WAKE','LAB_VSYNC_PRESENT']){
    assert.ok(server.includes(name+':String(process.env.'+name+"==='1')"),name);
    globalThis[name]=true;
    t.after(()=>{delete globalThis[name];});
  }
  assert.deepEqual(flags(),[true,true,true]);
  delete globalThis.requestAnimationFrame;
  assert.equal(new MetalDisplay(2,2,()=>{}).vsync,false,'no requestAnimationFrame, no vsync');
});
