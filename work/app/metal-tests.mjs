import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {check,operations,u64,u32,view} from './metal-wire.mjs';
import {VirtualMetal,transferLimit} from './virtual-metal.mjs';
import {MetalCommands,ranges} from './metal-commands.mjs';
import {colorTarget,compile} from './metal-pipeline.mjs';
import {MetalLink} from './guest-metal.mjs';
import {MetalDisplay} from './metal-display.mjs';

const set=(v,p,x)=>v.setUint32(p,x,true);
const word=(v,p,x)=>v.setBigUint64(p,BigInt(x),true);
function op(tag,...args){
  const bytes=new Uint8Array(8+args.length*8),v=view(bytes);
  set(v,0,tag);set(v,4,bytes.length);
  args.forEach((value,i)=>word(v,8+i*8,value));
  return bytes;
}
function request(code,sel=0,args=[],out=0){
  const bytes=new Uint8Array(176),v=view(bytes);
  set(v,0,0x4b4c4749);set(v,4,code);set(v,24,sel);
  set(v,28,args.length);set(v,32,out);
  args.forEach((x,i)=>word(v,48+i*8,x));
  return bytes;
}
function simulator(){
  const profile=Uint8Array.from(readFileSync(new URL('../virtual-metal/device.igdv',import.meta.url)));
  const gpu={count:0,createCommandEncoder:()=>({finish:()=>({})}),
    pushErrorScope(){},popErrorScope(){},queue:{submit(){gpu.count++;},onSubmittedWorkDone(){}}};
  const device=new VirtualMetal(gpu,profile,()=>{});
  const memory=new Uint8Array(32768),at=4<<20;
  const link={closed:[],wakeups:[],close(id){this.closed.push(id);},wake(slot){this.wakeups.push(slot);},
    read(id,start,n){check(id===1&&start>=at,'out of range');return memory.slice(start-at,start-at+n);},
    write(id,start,b){assert.equal(id,1);memory.set(b,start-at);}};
  const send=(b,slot=1)=>device.packet(link,slot,b);
  const call=async(sel,args=[],out=0)=>view((await send(request(4,sel,args,out))).bytes);
  return {gpu,device,link,memory,send,call,at};
}

test('Metal operation streams reject truncated, oversized and misaligned records',()=>{
  assert.equal(operations(op(3))[0][0],3);
  assert.throws(()=>operations(op(3).subarray(1)),/opcode/);
  for(const size of [0,1,7,9,24,0xfffffff8]){
    const b=op(3,0);set(view(b),4,size);
    assert.throws(()=>operations(b),/invalid op/);
  }
  assert.throws(()=>operations(op(0x10001)),/invalid op/);
  assert.throws(()=>u64(view(op(5,2n**60n)),8),/overflow/);
});

test('Metal link rejects invalid requests and isolates client resources',async()=>{
  const {send,device,link,call,at}=simulator();
  const status=async(b,s)=>u32(view((await send(b,s)).bytes),0);
  assert.notEqual(await status(new Uint8Array(175)),0);
  const info=(await send(request(1))).bytes;
  assert.equal(u32(view(info),176+16),1<<26);
  assert.ok(new TextDecoder().decode(info).includes('Tabphone WebGPU'));
  const opened=await send(request(2));
  assert.equal(opened.region,1);
  const attach=request(3),v=view(attach);
  word(v,8,1);
  const token=view(opened.bytes).getBigUint64(24,true);
  word(v,16,token^1n);
  assert.notEqual(await status(attach,2),0);
  word(v,16,token);
  assert.equal(await status(attach,2),0);
  assert.equal(u32(await call(0x100,[],5),0),0);
  assert.equal(u64(await call(0x101,[16384,16384],1),48),at);
  const client=device.clients.get(1);
  assert.throws(()=>client.validate(at+16383,2),/unmapped/);
  assert.throws(()=>client.validate(at,0),/unmapped/);
  assert.notEqual(u32(await call(0x103,[2**40,at,at+8192,513,512,0],1),0),0);
  await send(null);assert.deepEqual(link.closed,[]);
  await send(null,2);assert.deepEqual(link.closed,[1]);
  assert.equal(device.clients.size,0);
});

test('Rejected commands send failure and wake the waiter without submitting GPU work',async()=>{
  const {send,call,memory,gpu,link,at}=simulator();
  const queue=2**40+1,v=view(memory);
  await send(request(2));
  await call(0x100,[],5);
  await call(0x101,[16384,16384],1);
  assert.equal(u32(await call(0x103,[queue,at,at+4096,256,256,0],1),0),0);
  word(v,0,264);
  assert.notEqual(u32(await call(0),0),0);
  assert.notEqual(u32(await call(0,[at]),0),0);
  assert.equal(await send(request(4,0x107,[0],1)),null);
  const b=view(memory.subarray(256));
  word(v,0,64);set(b,0,768);set(b,4,64);word(b,8,13);
  word(b,16,queue);word(b,24,77);word(b,32,24);
  memory.set([...op(3),...op(0xffff),...op(4)],296);
  word(v,4096,224);word(v,4096+64,224);
  assert.equal(u32(await call(0,[at]),0),0);
  assert.equal(gpu.count,0);
  assert.equal(u64(v,64),64);
  assert.equal(u64(v,4096),304);
  assert.equal(u32(v,4352+224),1029);
  assert.equal(u32(v,4352),1024);
  assert.equal(u64(v,4352+16),77);
  assert.equal(u32(v,4352+40),5);
  assert.deepEqual(link.wakeups,[1]);
});

test('Metal signals commit after successful submission and preserve 64-bit values',async()=>{
  const {gpu}=simulator();
  const cmd=new MetalCommands(gpu,{id:1},()=>{});
  const create=op(528,0,2**40+4,0);
  await cmd.control(create);
  const id=2**40+4,value=2n**62n;
  await assert.rejects(cmd.control(op(528,0,2**41,0)),/namespace/);
  await assert.rejects(cmd.execute(op(6,id,value)),/future/);
  await assert.rejects(cmd.execute(Uint8Array.from([...op(5,id,value),...op(999)])),/unsupported/);
  assert.equal(cmd.objects.get(id).value,0n);
  assert.equal(gpu.count,0);
  assert.equal((await cmd.execute(op(5,id,value))).get(id),value);
  await cmd.execute(op(6,id,value));
  assert.equal(gpu.count,2);
  cmd.objects.set(id+1,cmd.objects.get(id));
  await cmd.execute(Uint8Array.from([...op(5,id,value+3n),...op(6,id+1,value+3n),...op(5,id+1,value+2n)]));
  assert.equal(cmd.objects.get(id).value,value+3n);
  cmd.close();assert.equal(cmd.objects.size,0);
});

test('kPresent consumes only a committed copy of the exact requested IOSurface',async()=>{
  const {device,send,at}=simulator(),shown=[];
  const present=async (id,slot=3)=>view((await send(request(11,0,[id,0,0],0),slot)).bytes);
  assert.equal(u32(await present(7),0),0xe00002c7);
  const display=device.display=new MetalDisplay(2,2,(frame,transfer)=>{
    assert.deepEqual(transfer,[frame.pixels]);
    shown.push(frame);
  });
  const record={buffer:{at},linear:{offset:8,pitch:16,scanout:'bgra8unorm'},width:2,height:2,allocation:{}};
  const writes=new Map([[7,record]]),staged=new Map();
  const payload=new Uint8Array(44).fill(93);
  payload[16]=5;payload[39]=9;
  display.stage(writes,at+4,payload.subarray(12,40),staged);
  assert.equal(u32(await present(7),0),0xe00002c7);
  display.commit(writes,staged);
  payload.fill(0);
  assert.equal(u32(await present(8),0),0xe00002c7);
  assert.equal(u32(await present(2**32+7),0),0xe00002c2);
  await send(request(2),4);
  assert.equal(u32(await present(7,4),0),0xe00002c2);
  const ok=await present(7);
  assert.equal(u32(ok,0),0);assert.equal(u64(ok,48),1);
  assert.equal(u32(await present(7),0),0xe00002c7);
  assert.equal(shown.length,1);
  assert.equal(shown[0].surface,7);assert.equal(shown[0].stride,16);
  const bytes=new Uint8Array(shown[0].pixels);
  assert.equal(bytes.length,24);assert.equal(bytes[0],5);assert.equal(bytes[23],9);
});

test('Metal display retires incomplete, released, superseded and blanked pictures',()=>{
  const display=new MetalDisplay(2,2,()=>assert.fail('stale display surface'));
  const buffer={at:32},allocation={};
  const write=(id,size=32,w=2,format='rgba16float')=>{
    const writes=new Map([[id,{buffer,allocation,width:w,height:2,linear:{offset:0,pitch:16,scanout:format}}]]);
    const staged=new Map();
    display.stage(writes,32,new Uint8Array(size),staged);
    display.commit(writes,staged);
  };
  write(1);write(2);write(3);
  assert.equal(display.frames.size,2);
  assert.equal(display.present(1),false);
  write(2,31);assert.equal(display.present(2),false);
  write(3,32,1);assert.equal(display.present(3),false);
  write(4);write(4,32,2,null);assert.equal(display.present(4),false);
  write(5);display.release(buffer);assert.equal(display.present(5),false);
  write(6);display.release({allocation});assert.equal(display.present(6),false);
  write(7);display.present(0);assert.equal(display.present(7),false);
});

test('Metal mailbox bounds, response order and owner',()=>{
  const link=new MetalLink({},()=>{}),header=new Uint8Array(4096);
  assert.throws(()=>link.access(0,header,true),/Invalid Metal packet/);
  assert.throws(()=>link.access(4096+transferLimit-1,header,true),/boundary/);
  link.slot=1;link.read(1,0,8);
  header.set(new Uint8Array(new Uint32Array([3,8,1]).buffer));
  assert.throws(()=>link.access(0,header,true),/order/);
  header.set(new Uint8Array(new Uint32Array([2,8,2]).buffer));
  assert.throws(()=>link.access(0,header,true),/order/);
});

test('Metal readback ranges leave gaps in guest buffers intact',()=>{
  assert.deepEqual(ranges([[32,48],[8,16],[36,40],[16,20],[4,12]]),[[4,20],[32,48]]);
  assert.deepEqual(ranges([]),[]);
});

test('Metal color mask and premultiplied source-over blend equations',()=>{
  const v=view(new Uint8Array(168));
  set(v,160,12);set(v,132,1);
  for(const start of [136,148]){set(v,start,1);set(v,start+4,5);}
  const target=colorTarget(v,'bgra8unorm');
  assert.equal(target.writeMask,3);
  assert.deepEqual(target.blend.alpha,{operation:'add',srcFactor:'one',dstFactor:'one-minus-src-alpha'});
  assert.deepEqual(target.blend.color,target.blend.alpha);
  set(v,136,18);
  assert.throws(()=>colorTarget(v,'bgra8unorm'),/blend factors/);
});

test('Guest sampler state retains filtering, address modes and resource identity',async()=>{
  let state;
  const gpu={createSampler(input){state=input;return state;}};
  const cmd=new MetalCommands(gpu,{id:1},()=>{});
  const id=2**40+17,bytes=new Uint8Array(80),v=view(bytes);
  set(v,0,522);set(v,4,80);word(v,16,id);
  set(v,24,1);set(v,28,1);set(v,32,2);set(v,36,2);set(v,40,0);
  set(v,56,1);v.setFloat32(64,5,true);set(v,68,1);
  const event=view(await cmd.control(bytes,51));
  assert.equal(u32(event,0),1028);
  assert.equal(u64(event,8),51);
  assert.equal(u64(event,24),id);
  assert.equal(state.mipmapFilter,'linear');
  assert.equal(state.addressModeU,'repeat');
  assert.equal(state.addressModeV,'clamp-to-edge');
  assert.equal(state.lodMaxClamp,5);
  cmd.close();set(v,68,0);
  await assert.rejects(cmd.control(bytes,52),/sampler/);
});

test('Named events hold a GPU queue until the display releases its previous surface',async()=>{
  const {send,call,memory,gpu,link,at,device}=simulator();
  const base=2**40,queue=base+1,listen=base+2,id=base+3,alias=base+4,v=view(memory);
  const port=async(op,args,out=0)=>view((await send(request(op,0,args,out))).bytes);
  await send(request(2));
  await call(0x100,[],5);
  await call(0x101,[16384,16384],1);
  for(const [q,offset] of [[queue,0],[listen,8192]])
    assert.equal(u32(await call(0x103,[q,at+offset,at+offset+4096,256,256,0],1),0),0);
  const c=device.clients.get(1);
  await c.commands.control(op(528,0,id,1));
  const name=u64(await port(5,[]),48);
  assert.notEqual(u32(await port(6,[name,2,id,listen],1),0),0);
  assert.equal(u32(await port(6,[name,1,id,listen],1),0),0);
  assert.notEqual(u32(await port(6,[name,1,id,listen],1),0),0);
  assert.equal(u64(await port(7,[name,1,alias,listen],2),56),1);
  assert.equal(await send(request(9,0,[name,3,2000]),3),null);
  const stream=Uint8Array.from([...op(6,alias,2),...op(5,id,3)]);
  const b=view(memory.subarray(256));
  word(v,0,40+stream.length);set(b,0,768);set(b,4,40+stream.length);word(b,8,7);
  word(b,16,queue);word(b,24,101);word(b,32,stream.length);
  memory.set(stream,296);
  assert.equal(u32(await call(0,[at]),0),0);
  assert.equal(gpu.count,0);
  assert.equal(u64(v,4096),0);
  assert.equal(u32(await port(10,[name,1]),0),0);
  assert.equal(gpu.count,0);
  assert.equal(u32(await port(10,[name,2]),0),0);
  assert.equal(gpu.count,1);
  assert.equal(c.pendingBytes,0);
  assert.equal(u64(v,4096),104);
  assert.equal(u32(v,4352+24),1025);
  assert.equal(u64(v,4352+24+24),3);
  assert.equal(u64(v,12288),96);
  assert.equal(u64(v,12544+64+16),alias);
  assert.deepEqual(link.wakeups,[3]);
  assert.equal(u64(await port(9,[name,3,0]),48),3);
  assert.notEqual(u32(await port(9,[name,4,0]),0),0);
  assert.equal(u32(await port(8,[name]),0),0);
  assert.notEqual(u32(await port(7,[name,1,base+5,listen],2),0),0);
  assert.equal(c.commands.objects.get(alias).value,3n);
});

test('A display wait times out without signalling or leaving a stale socket wake',async()=>{
  const {device,link,send}=simulator();
  const event={value:1n};
  device.ports.set(7,event);
  const received=[];
  link.wake=(slot,data)=>received.push([slot,u32(view(data),0),u64(view(data),48)]);
  assert.equal(await send(request(9,0,[7,2,1000]),2),null);
  device.displayWaits.get(2).until=0;
  await device.poll(link);
  assert.deepEqual(received,[[2,0xe00002d6,1]]);
  assert.equal(await send(request(9,0,[7,2,1000]),2),null);
  await send(null,2);
  assert.equal(device.displayWaits.size,0);
  assert.equal(event.value,1n);
});

test('Compute submissions reject a missing pipeline and unsupported descriptors',async()=>{
  const {gpu}=simulator();
  const cmd=new MetalCommands(gpu,{id:1},()=>{});
  const bytes=new Uint8Array(104),v=view(bytes);
  set(v,0,526);set(v,4,104);word(v,16,2**40+1);
  set(v,32,96);set(v,36,6);
  bytes.set(new TextEncoder().encode('D8F18H'),96);
  set(v,44,1);set(v,40,104);
  const event=view(await cmd.control(bytes,51));
  assert.equal(u32(event,0),1026);
  assert.equal(u32(event,68),1);
  assert.equal(u32(event,72),1);
  assert.equal(cmd.objects.size,0);
  const batch=Uint8Array.from([...op(2,0),...op(8207,8,8,1,1,1,1),...op(4)]);
  await assert.rejects(cmd.execute(batch),/compute threads/);
  assert.equal(gpu.count,0);
});

test('Returned Metal region spans are scrubbed before reuse and respect live neighbors',async()=>{
  const {send,device,link,call,at}=simulator();
  const wiped=[];
  link.zero=(...args)=>wiped.push(args);
  await send(request(2));
  await call(0x100,[],5);
  const allocate=async(n,a)=>u64(await call(0x101,[n,a],1),48);
  assert.equal(await allocate(1,1),at);
  const second=await allocate(1,65536);
  assert.equal(second,at+65536);
  assert.equal(u32(await call(0x102,[at]),0),0);
  assert.equal(await allocate(65536,1),at);
  assert.deepEqual(wiped,[[1,at,65536]]);
  const client=device.clients.get(1);
  assert.equal(client.blocks.get(second),16384);
  assert.equal(await allocate(1,1),second+16384);
  assert.equal(u32(await call(0x102,[second]),0),0);
  assert.notEqual(u32(await call(0x102,[second]),0),0);
});

test('Heap query covers all mip slices and placements cannot overlap',async()=>{
  const gpu={limits:{maxTextureDimension3D:2048}};
  const cmd=new MetalCommands(gpu,{id:1},()=>{});
  const heap=2**40+1;
  const control=(tag,id,n)=>{
    const data=new Uint8Array(n),v=view(data);
    set(v,0,tag);set(v,4,n);word(v,16,id);
    return data;
  };
  const query=control(536,heap,72);
  for(const [i,n] of [70,7,8,8,8,3,1,1].entries())set(view(query),24+i*4,n);
  const answer=view(await cmd.control(query,87));
  assert.equal(u32(answer,0),1027);
  assert.equal(u64(answer,8),87);
  assert.equal(u64(answer,24),2560);
  assert.equal(u64(answer,32),256);
  assert.equal(cmd.objects.size,0);
  set(view(query),24+28,4);
  await assert.rejects(cmd.control(query,88),/texture type/);
  const h=control(514,heap,48);
  word(view(h),32,4096);
  await cmd.control(h);
  const placement=cmd.place(heap,0,2560);
  placement.heap.placements.add(placement);
  assert.throws(()=>cmd.place(heap,2048,1024),/overlapping/);
  assert.throws(()=>cmd.place(heap,3072,1025),/range/);
  assert.equal(cmd.place(heap,2560,1536).end,4096);
  cmd.objects.set(heap+1,{kind:'texture',placement,size:0});
  cmd.remove(heap+1);
  assert.equal(cmd.place(heap,0,4096).end,4096);
  cmd.close();
});

test('3D Metal transfers preserve the slice stride and reject a slice past the mip',async()=>{
  const {transferTexture}=await import('./metal-render.mjs');
  const texture={kind:'texture',samples:1,bpp:4,mips:2,width:64,height:8,depth:8};
  const calls=[],spans=[];
  const encode=(z,d,step=72)=>{
    const desc=op(12289,2,1,4,32,step,6,2,d,0,1,3,1,z);
    transferTexture(12289,view(desc.subarray(8)),new Map([[1,texture]]),
      (...args)=>spans.push(args),{copyBufferToTexture:(src,dst)=>calls.push([src.offset,...dst.origin])},()=>{},()=>{});
  };
  encode(2,2);
  assert.deepEqual(calls,[[4,3,1,2],[36,3,2,2],[76,3,1,3],[108,3,2,3]]);
  assert.deepEqual(spans,[[2,4,128,false,true]]);
  assert.throws(()=>encode(3,2),/region/);
  assert.throws(()=>encode(1,2,60),/pitch/);
  assert.equal(calls.length,4);
});

test('Depth attachment and stencil operations select the right WebGPU state',async()=>{
  const {depthAttachment,depthState,drawPipeline}=await import('./metal-state.mjs');
  const desc=view(new Uint8Array(80)),pass=view(new Uint8Array(152));
  set(desc,24,1);set(desc,28,1);
  for(const p of [32,56]){
    set(desc,p,7);set(desc,p+12,2);set(desc,p+16,255);set(desc,p+20,15);
  }
  const ds=depthState(desc);
  word(pass,24,1);word(pass,88,1);set(pass,48,2);set(pass,52,1);
  set(pass,104,2);set(pass,108,0);set(pass,144,42);
  pass.setFloat64(40,.75,true);
  const texture={aspect:true,format:'depth24plus-stencil8',handle:{createView:()=>1}};
  const objects=new Map([[1,texture]]);
  const depth=depthAttachment(pass,objects);
  assert.equal(depth.item.depthClearValue,.75);
  assert.equal(depth.item.depthStoreOp,'store');
  assert.equal(depth.item.stencilClearValue,42);
  assert.equal(depth.item.stencilStoreOp,'discard');
  const pipeline={depthFormat:texture.format,variants:new Map(),descriptor:{}};
  const render={pipeline,cmd:{gpu:{createRenderPipeline:descriptor=>descriptor}},depth,ds,frontFace:'cw',cullMode:'back'};
  const handle=drawPipeline(render,4,{format:'uint16'});
  assert.equal(handle.primitive.stripIndexFormat,'uint16');
  assert.equal(handle.depthStencil.depthCompare,'less');
  assert.equal(handle.depthStencil.stencilBack.passOp,'replace');
  assert.equal(handle.depthStencil.stencilWriteMask,15);
  assert.equal(drawPipeline(render,4,{format:'uint16'}),handle);
  assert.notEqual(drawPipeline(render,4,{format:'uint32'}),handle);
  set(desc,24,8);
  assert.throws(()=>depthState(desc),/depth stencil/);
  word(pass,88,2);
  assert.throws(()=>depthAttachment(pass,objects),/separate/);
});

test('Image dispatch barriers check both the resource type and the client object',async()=>{
  const {Compute}=await import('./metal-compute.mjs');
  const compute=new Compute(view(new Uint8Array()),{objects:new Map([[7,{kind:'texture'}]])});
  const barrier=(...args)=>compute.op(8211,view(op(8211,...args).subarray(8)));
  barrier(1,2,7);
  assert.throws(()=>barrier(1,1,7),/resource/);
  assert.throws(()=>barrier(1,2,9),/resource/);
  assert.throws(()=>barrier(2,2,7),/length/);
});

test('Nested texture views retain the allocation and charge until the last release',async()=>{
  const {gpuView}=await import('./metal-view.mjs');
  const cmd=new MetalCommands({},{id:1},()=>{});
  const base=2**40;
  let destroyed=0;
  cmd.allocated=16384;
  const item={kind:'texture',width:128,height:32,depth:1,mips:8,baseMip:0,type:2,baseSlice:0,slices:1,format:'r8unorm',
    size:cmd.allocated,allocation:{refs:1,format:'r8unorm'},handle:{destroy(){destroyed++;},createView:d=>d}};
  cmd.objects.set(base,item);
  const make=(key,parent,start,n,fmt=10)=>{
    const data=new Uint8Array(72),v=view(data);
    set(v,0,535);word(v,16,key);word(v,24,parent);
    for(const [p,x] of [[40,fmt],[44,1],[48,2],[52,start],[56,n],[64,1]])set(v,p,x);
    return cmd.control(data,0);
  };
  await make(base+1,base,3,5);
  await make(base+2,base+1,3,2);
  await assert.rejects(make(base+3,base+2,1,2),/range/);
  await assert.rejects(make(base+3,base+2,0,1,70),/format/);
  cmd.remove(base+1);cmd.remove(base);
  assert.equal(destroyed,0);assert.equal(cmd.allocated,16384);
  const view2=cmd.objects.get(base+2);
  assert.deepEqual([view2.width,view2.height],[2,1]);
  assert.deepEqual(gpuView(view2,1,1),{format:'r8unorm',baseMipLevel:7,mipLevelCount:1,dimension:'2d',baseArrayLayer:0,arrayLayerCount:1});
  cmd.close();assert.equal(cmd.allocated,0);assert.equal(destroyed,1);
});

test('A one-byte heap transfer pads only GPU storage and never reads the next allocation',async()=>{
  const writes=[],reads=[],gpuData=[];
  const encoder={copyBufferToTexture(){},copyTextureToBuffer(){},copyBufferToBuffer(){},finish(){}};
  const gpu={createCommandEncoder:()=>encoder,pushErrorScope(){},popErrorScope(){},
    createBuffer:({size})=>({mapAsync(){},getMappedRange(){assert.equal(size,4);return Uint8Array.of(42,1,2,3).buffer;},unmap(){},destroy(){}}),
    queue:{writeBuffer(_,at,bytes){gpuData.push([at,...bytes]);},submit(){},onSubmittedWorkDone(){}}};
  const profile={submissions:0,commandMs:0,encodeMs:0,uploadMs:0,waitMs:0,writebackMs:0};
  const cmd=new MetalCommands(gpu,{device:{profile},read(at,n){reads.push([at,n]);return Uint8Array.of(42);},
    write(at,data){writes.push([at,...data]);}},()=>{});
  cmd.objects.set(1,{kind:'buffer',handle:{},size:1,at:400});
  cmd.objects.set(2,{kind:'texture',samples:1,bpp:1,mips:1,width:1,height:1,depth:1});
  cmd.objects.set(3,{kind:'buffer',handle:{},size:1,at:401});
  const stream=width=>Uint8Array.from([...op(3),...op(12289,1,2,0,1,1,width,1,1,0,0,0,0,0),
    ...op(12291,2,3,0,0,0,0,0,1,1,1,0,1,1),...op(4)]);
  const saved=[globalThis.GPUBufferUsage,globalThis.GPUMapMode];
  try{
    globalThis.GPUBufferUsage={COPY_DST:8,MAP_READ:1};
    globalThis.GPUMapMode={READ:1};
    await cmd.execute(stream(1));
    assert.deepEqual(reads,[[400,1]]);
    assert.deepEqual(gpuData,[[0,42,0,0,0]]);
    assert.deepEqual(writes,[[401,42]]);
    await assert.rejects(cmd.execute(stream(2)),/region/);
    assert.equal(profile.submissions,1);
    assert.ok(Math.abs(profile.commandMs-profile.encodeMs-profile.uploadMs-profile.waitMs-profile.writebackMs)<1e-6);
  }finally{
    [globalThis.GPUBufferUsage,globalThis.GPUMapMode]=saved;
  }
});

test('Visibility descriptors reject bad offsets, foreign buffers and unsupported sample counting',async()=>{
  const {Render}=await import('./metal-render.mjs');
  const bytes=new Uint8Array(168),v=view(bytes);
  const cmd={objects:new Map([[2,{kind:'buffer',size:24}],[3,{kind:'texture',size:24}]])};
  const pass=()=>new Render(v,cmd);
  set(v,4,16);word(v,152,2);
  const render=pass();
  const mode=(m,offset)=>render.op(4132,view(op(4132,m,offset).subarray(8)));
  mode(1,0);assert.equal(render.visibilityOffset,0);
  mode(1,16);assert.equal(render.visibilityOffset,16);
  mode(0,0);assert.equal(render.visibilityOffset,undefined);
  assert.throws(()=>mode(1,4),/offset/);
  assert.throws(()=>mode(1,24),/offset/);
  assert.throws(()=>mode(2,0),/mode/);
  set(v,160,1);assert.equal(pass().visibility.accumulate,true);
  set(v,160,2);assert.throws(pass,/visibility buffer/);
  set(v,160,0);word(v,152,3);assert.throws(pass,/visibility buffer/);
  word(v,152,2);set(v,164,1);assert.throws(pass,/visibility buffer/);
  assert.throws(()=>new Render(view(bytes.subarray(0,152)),cmd),/attachments/);
});

test('VectorKit pairs keep specialization and vertex and fragment buffer slots distinct',async()=>{
  const {mapProfile,mapBindings}=await import('./metal-maps.mjs');
  assert.equal(mapProfile('Grid::grid_vertex','Clear::clear_fragment'),0);
  const maps=mapProfile('Grid::grid_vertex','Grid::grid_fragment');
  assert.equal(maps,76);
  const copy=(pipe)=>{
    const writes=[];
    mapBindings({vertex:'v',fragment:'f'},pipe,[],(...args)=>writes.push(args));
    return writes;
  };
  const shared=[['v',1,0,80],['v',3,80,80],['v',4,160,64],['f',0,224,80],['f',1,304,64]];
  assert.deepEqual(copy({maps}),shared);
  assert.deepEqual(copy({maps,spline:true}),[...shared,['v',2,368,368]]);
  assert.deepEqual(copy({maps:74}),[['v',1,0,32],['f',1,32,32]]);
});

test('VectorKit stages use separate buffer and texture slots after specialization',async()=>{
  const {mapProfile,mapBindings,vectorLayout}=await import('./metal-maps.mjs');
  const vs='GlyphWithNormalHalo::glyphWithNormalHalo_vertex';
  assert.equal(mapProfile(vs,'Icon::icon_fragment'),0);
  const maps=mapProfile(vs,'GlyphWithNormalHalo::glyphWithNormalHalo_fragment');
  assert.equal(maps,174);
  const vector=vectorLayout([0,0,0,0,0,0,0,8,128],[0,0,0,8,0,16,0,0,257]);
  assert.equal(vector.size,13*512+16);
  assert.equal(vector.prelude.includes('mapVSampler7'),false);
  assert.match(vector.prelude,/mapFSampler0/);
  const tex=name=>({kind:'texture',samples:1,slices:1,format:'rgba8unorm',mips:1,handle:{createView:()=>name}});
  const s={kind:'sampler',state:'sampler',normalized:true,descriptor:{magFilter:'nearest',minFilter:'nearest',
    addressModeU:'clamp-to-edge',addressModeV:'clamp-to-edge'}};
  const table=(n,t)=>new Map([[n,t]]);
  const render={vertex:'v',fragment:'f',target:tex('target'),inputs:new Set(),sync(){},
    vertexTextures:table(7,tex('transforms')),vertexSamplers:table(7,s),textures:table(0,tex('atlas')),samplers:table(0,s)};
  const copies=[],bindings=[];
  mapBindings(render,{maps,vector},bindings,(...args)=>copies.push(args));
  assert.deepEqual(copies,[['v',7,3584,8],['f',3,5632,8],['f',5,6656,16]]);
  assert.deepEqual(bindings.map(e=>e.resource),['transforms','atlas','sampler']);
  render.vertexTextures.clear();
  assert.throws(()=>mapBindings(render,{maps,vector},[],()=>{}),/vector texture 7/);
});

test('Glyph atlas blits validate identity regions and snapshot moves in GPU order',async()=>{
  const {copyTexture}=await import('./metal-render.mjs');
  const t={kind:'texture',handle:{},format:'rg8unorm',bpp:2,width:256,height:128,depth:1,mips:1,slices:1,samples:1};
  const objects=new Map([[1,t]]),steps=[];
  const enc={
    copyTextureToBuffer(src,linear,extent){steps.push([src.origin,linear.bytesPerRow,extent]);},
    copyBufferToTexture(linear,dst,extent){steps.push([dst.origin,linear.bytesPerRow,extent]);}
  };
  const copy=(y,w=55,mip=0)=>copyTexture(12293,view(op(12293,1,1,0,0,0,0,0,w,1,1,0,mip,0,y,0).subarray(8)),
    objects,enc,(_,write)=>steps.push(write),size=>{assert.equal(size,256);return {};});
  copy(0);
  assert.deepEqual(steps,[]);
  assert.throws(()=>copy(0,257),/bounds/);
  assert.throws(()=>copy(128),/bounds/);
  assert.throws(()=>copy(0,55,1),/texture level/);
  copy(61);
  assert.deepEqual(steps,[false,[[0,0,0],256,[55,1,1]],[[0,61,0],256,[55,1,1]],true]);
});

test('Render and compute residency records put the resource kind in different words',async()=>{
  const {residency}=await import('./metal-wire.mjs');
  const objects=new Map([[11,{kind:'heap'}],[12,{kind:'buffer'}],[13,{kind:'texture'}]]);
  const run=(tag,...args)=>residency(tag,view(op(tag,...args).subarray(8)),objects);
  run(4171,1,11);run(4172,1,3,11);run(8210,1,11);
  run(4173,2,1,12,1,13,2);run(4174,2,1,2,12,1,13,2);
  run(8209,2,1,1,12,2,13);
  assert.throws(()=>run(4174,1,1,2,2,13),/resident resource/);
  assert.throws(()=>run(8209,1,1,13,2),/resident resource/);
  assert.throws(()=>run(4171,1,13),/resident resource/);
  assert.throws(()=>run(4172,1,1,11,11),/count/);
});

test('MSAA resolves can select a mip and layer and change destinations before endEncoding',async()=>{
  const {Render}=await import('./metal-render.mjs');
  const target={kind:'texture',samples:4,mips:1,slices:1,format:'rgba8unorm',width:8,height:8,handle:{createView:o=>o}};
  const resolve={...target,width:32,height:32,samples:1,slices:6,mips:6};
  const cmd={objects:new Map([[1,target],[2,resolve]])};
  const v=new DataView(new ArrayBuffer(240));
  set(v,0,1);word(v,152,1);word(v,160,2);set(v,204,2);set(v,224,2);set(v,228,3);
  let result;
  const encoder={beginRenderPass({colorAttachments:[c]}){result=c.resolveTarget;return {end(){}};}};
  const render=new Render(v,cmd,null,encoder,[],()=>{});
  assert.equal(render.colors[0].resolve.baseSlice,3);
  const bind=(mip,slice)=>render.op(4151,view(op(4151,2,slice,0,mip,0,0).subarray(8)));
  assert.throws(()=>bind(1,4),/resolve target/);
  assert.throws(()=>bind(2,6),/resolve target/);
  bind(2,5);
  render.end();
  assert.equal(result.baseArrayLayer,5);
  assert.equal(result.baseMipLevel,2);
});

test('A signal before a future wait releases the display without completing or replaying the buffer',async()=>{
  const {send,call,memory,gpu,device,at}=simulator();
  const base=2**40,queue=base+1,id=base+2,v=view(memory);
  await send(request(2));
  await call(0x100,[],5);await call(0x101,[16384,16384],1);
  assert.equal(u32(await call(0x103,[queue,at,at+4096,512,512,0],1),0),0);
  const c=device.clients.get(1);
  await c.commands.control(op(528,0,id,1));
  const stream=Uint8Array.from([...op(5,id,2),...op(6,id,3),...op(5,id,4),...op(6,id,5),...op(5,id,6)]);
  const b=view(memory.subarray(256));
  word(v,0,40+stream.length);set(b,0,768);set(b,4,40+stream.length);word(b,8,7);
  word(b,16,queue);word(b,24,101);word(b,32,stream.length);
  memory.set(stream,296);word(v,4104,6);
  assert.equal(u32(await call(0,[at]),0),0);
  const entry=c.commands.objects.get(id);
  const checkPrefix=(count,size)=>{
    assert.equal(gpu.count,count);
    assert.equal(entry.value,BigInt(count*2));
    assert.equal(c.pendingBytes,stream.length+40);
    assert.equal(u64(v,4096),size);
    assert.equal(u64(v,4104),6);
    assert.equal(u32(v,4352),1029);
    assert.equal(u32(v,4352+size-32),1025);
  };
  checkPrefix(1,56);
  await device.resume(c.link);
  checkPrefix(1,56);
  entry.value=3n;await device.resume(c.link);
  checkPrefix(2,88);
  entry.value=5n;await device.resume(c.link);
  assert.equal(gpu.count,3);
  assert.equal(entry.value,6n);
  assert.equal(c.pendingBytes,0);
  assert.equal(u64(v,4096),168);
  assert.equal(u64(v,4104),7);
  assert.equal(u32(v,4352+120),1024);
  assert.equal(u32(v,4352+160),0);
});

test('Depth clipping defaults to clip and clamp requires the WebGPU depth-clip-control feature',async()=>{
  const {Render}=await import('./metal-render.mjs');
  const {drawPipeline}=await import('./metal-state.mjs');
  const features=new Set(),gpu={features,createRenderPipeline:descriptor=>descriptor};
  const pass=new Render(new DataView(new ArrayBuffer(152)),{gpu,objects:new Map()});
  pass.pipeline={pipeline:{},depthFormat:null,descriptor:{},variants:new Map()};
  const mode=n=>pass.op(4125,view(op(4125,n).subarray(8)));
  mode(0);assert.equal(drawPipeline(pass),pass.pipeline.pipeline);
  assert.throws(()=>mode(1),/clamp unavailable/);
  features.add('depth-clip-control');
  mode(1);const clamped=drawPipeline(pass);
  assert.equal(clamped.primitive.unclippedDepth,true);
  mode(0);assert.equal(drawPipeline(pass),pass.pipeline.pipeline);
  mode(1);assert.equal(drawPipeline(pass),clamped);
  assert.throws(()=>mode(2),/clip mode/);
});

test('Default and explicit single-view amplification preserve one viewport and target layer',async()=>{
  const {Render}=await import('./metal-render.mjs');
  const render=new Render(new DataView(new ArrayBuffer(152)),{objects:new Map()});
  const mapping=(...words)=>render.op(4170,view(op(4170,...words).subarray(8)));
  mapping(0);mapping(1,0);
  assert.throws(()=>mapping(1),/amplification/);
  assert.throws(()=>mapping(1,1),/amplification/);
  assert.throws(()=>mapping(1,2**32),/amplification/);
  assert.throws(()=>mapping(2,0,0),/amplification/);
});

test('Render and compute LOD bindings preserve original sampler state and validate ranges',async()=>{
  const {Render}=await import('./metal-render.mjs');
  const {Compute}=await import('./metal-compute.mjs');
  const gpu={createSampler:d=>d},descriptor={lodMinClamp:0,lodMaxClamp:4,minFilter:'linear'};
  const sampler={kind:'sampler',mips:2,descriptor,state:descriptor};
  const cmd={gpu,objects:new Map([[1,sampler]])};
  const render=new Render(new DataView(new ArrayBuffer(152)),cmd);
  const compute=new Compute(new DataView(new ArrayBuffer(0)),cmd);
  const clamp=view(op(4166,2,1,1,0).subarray(8));
  clamp.setFloat32(24,1,true);clamp.setFloat32(28,2,true);
  render.op(4166,clamp);render.op(4165,clamp);compute.op(8200,clamp);
  for(const s of [render.vertexSamplers.get(2),render.samplers.get(2),compute.samplers[2]])
    assert.deepEqual(s.state,{lodMinClamp:1,lodMaxClamp:2,minFilter:'linear'});
  assert.equal(sampler.state.lodMaxClamp,4);
  clamp.setFloat32(28,NaN,true);
  assert.throws(()=>render.op(4166,clamp),/LOD/);
  clamp.setFloat32(28,0,true);
  assert.throws(()=>compute.op(8200,clamp),/LOD/);
  word(clamp,16,0);
  render.op(4166,clamp);assert.equal(render.samplers.get(2),undefined);
  word(clamp,0,16);assert.throws(()=>compute.op(8200,clamp),/binding/);
  word(clamp,0,0);word(clamp,16,42);assert.throws(()=>render.op(4165,clamp),/unknown sampler/);
  const barrier=(scope,after,before)=>render.op(4119,view(op(4119,scope,after,before).subarray(8)));
  barrier(7,3,3);
  assert.throws(()=>barrier(8,3,3),/render barrier/);
  assert.throws(()=>barrier(2,1,4),/render barrier/);
});

test('Full-size transitions share the device budget across all clients',()=>{
  const device={clients:new Map()};
  const a=new MetalCommands({}, {device,id:1}),b=new MetalCommands({}, {device,id:2});
  device.clients.set(1,{commands:a});device.clients.set(2,{commands:b});
  a.allocated=400<<20;
  assert.equal(a.capacity,768<<20);
  assert.equal(a.temporaryCapacity,192<<20);
  assert.equal(b.capacity,624<<20);
  b.allocated=500<<20;
  assert.equal(a.capacity,524<<20);
  assert.equal(a.temporaryCapacity,188<<20);
  a.allocated=524<<20;
  assert.equal(a.temporaryCapacity,64<<20);
  device.clients.delete(2);
  assert.equal(a.capacity,768<<20);
});

test('Transition sampler preserves 8x anisotropy and rejects incompatible filtering',async()=>{
  const cmd=new MetalCommands({createSampler:d=>d},{id:1});
  const bytes=new Uint8Array(80),v=view(bytes);
  set(v,0,522);set(v,4,80);word(v,16,2**40+1);
  set(v,24,1);set(v,28,1);set(v,32,2);set(v,56,8);
  v.setFloat32(64,3.402823466e38,true);set(v,68,1);
  await cmd.control(bytes,1);
  assert.equal(cmd.objects.get(2**40+1).descriptor.maxAnisotropy,8);
  cmd.close();set(v,56,17);
  await assert.rejects(cmd.control(bytes,2),/anisotropic/);
  set(v,56,8);set(v,32,1);
  await assert.rejects(cmd.control(bytes,3),/anisotropic/);
});

test('XR10 respects plane pitches and rejects overlapping and truncated alpha',async()=>{
  const {xrLayout}=await import('./metal-xr.mjs');
  const v=new DataView(new ArrayBuffer(160));
  set(v,120,0x62336138);set(v,124,2);set(v,128,1170);set(v,132,2532);
  word(v,136,12315648);word(v,144,1280);
  const checkXR=length=>xrLayout(v,550,1170,2532,0,4864,length);
  const layout=checkXR(15556640);
  assert.equal(layout.stride,1280);assert.equal(layout.alpha,12315648);
  assert.throws(()=>checkXR(layout.end-1),/alpha range/);
  word(v,136,4096);assert.throws(()=>checkXR(15556640),/alpha range/);
  set(v,120,0x77333072);set(v,124,0);
  assert.equal(xrLayout(v,554,1170,2532,0,4864,12315680).stride,0);
});

test('Framebuffer reads advance by primitive, including triangle strips and instances',async()=>{
  const {fetchPlan,checkFetchBudget}=await import('./metal-render.mjs');
  const draws=(n,scissor)=>Array.from({length:n},()=>({snapshot:{},scissor,plan:{total:1}}));
  checkFetchBudget(draws(701,[0,0,756,633]),1170,2532);
  assert.throws(()=>checkFetchBudget(draws(701),1170,2532),/limit/);
  assert.throws(()=>checkFetchBudget(draws(1025,[0,0,1,1]),1170,2532),/limit/);
  const terrain=Array.from({length:129},()=>({pipe:{vector:{prior:true}}}));
  assert.throws(()=>checkFetchBudget(terrain,1170,2532),/limit/);
  checkFetchBudget(terrain.map(d=>({...d,scissor:[0,0,256,256]})),1170,2532);
  assert.deepEqual(fetchPlan(4,4,3,'none'),{width:3,step:1,perInstance:2,total:6});
  assert.deepEqual(fetchPlan(0,8,2,'none'),{width:1,step:1,perInstance:8,total:16});
  assert.deepEqual(fetchPlan(2,7,1,'none'),{width:2,step:1,perInstance:6,total:6});
  assert.deepEqual(fetchPlan(3,18,1,'back'),{width:3,step:3,perInstance:6,total:6});
  assert.deepEqual(fetchPlan(0,768,1,'none',true),{width:768,step:768,perInstance:1,total:1});
  assert.deepEqual(fetchPlan(1,392,2,'none',true),{width:392,step:392,perInstance:1,total:2});
  assert.throws(()=>fetchPlan(3,18,86,'none'),/limit/);
  assert.throws(()=>fetchPlan(4,4,1,'back'),/culled/);
});

test('Metal border modes preserve the active slot and the implicit alpha channel',async()=>{
  const {addressFlags,samplingMode}=await import('./metal-sampling.mjs');
  const linear={minFilter:'linear',magFilter:'linear',maxAnisotropy:1};
  const sampler={descriptor:linear,addressFlags:addressFlags(4,0,0,true),mips:0};
  assert.equal(samplingMode(sampler,{format:'rgba8unorm'}),18);
  assert.equal(samplingMode(sampler,{format:'r8unorm'}),146);
  assert.equal(samplingMode(sampler,{format:'r8unorm',alphaOnly:true}),18);
  assert.equal(addressFlags(2,3,0,false),0);
  assert.equal(addressFlags(1,1,0,false),5);
  assert.throws(()=>addressFlags(5,5,3,false),/border/);
  assert.throws(()=>samplingMode({...sampler,mips:2},{mips:6}),/mip chain/);
});

test('Metal inline requests and gathered reads fit a split first sector',async()=>{
  const header=new Uint8Array(512),v=view(header),link=new MetalLink({},()=>{});
  link.slot=3;
  const response=(code,n)=>{
    header.fill(0);set(v,0,code);set(v,4,n);set(v,8,3);
  };
  const write=link.write(1,8,new Uint8Array(496).fill(59));
  link.access(0,header,false);
  assert.equal(header[16],59);assert.equal(header[511],59);
  response(3,0);link.access(0,header,true);await write;
  const batch=link.gather(1,[[128,4],[256,8]]);
  link.access(0,header,false);
  assert.deepEqual([...new Uint32Array(header.buffer,0,8)],[9,16,1,12,128,4,256,8]);
  response(9,12);header.fill(73,16,28);link.access(0,header,true);
  header.fill(0);
  assert.deepEqual(await batch,new Uint8Array(12).fill(73));
  assert.throws(()=>link.gather(1,Array(63).fill([0,8])),/count/);
  assert.throws(()=>link.gather(1,[[0,transferLimit],[8,1]]),/span/);
  assert.throws(()=>link.gather(1,[[(256<<20)-1,4]]),/span/);
});

test('direct Metal payloads respect the final partial page in both directions',async()=>{
  const link=new MetalLink({},()=>{}),header=new Uint8Array(512),v=view(header);
  link.slot=1;
  const area=new Uint8Array(5002).fill(77),dst=area.subarray(1,5001);
  const read=link.read(1,0,dst.length,dst);
  const page=new Uint8Array(4096);
  link.access(4096,page.fill(11),true);
  link.access(8192,page.fill(17),true);
  set(v,0,2);set(v,4,5000);set(v,8,1);link.access(0,header,true);
  assert.equal(await read,dst);
  assert.equal(dst[4095],11);assert.equal(dst[4096],17);assert.equal(dst[4999],17);
  assert.equal(area[0],77);assert.equal(area[5001],77);
  const write=link.write(1,0,dst);
  link.access(8192,page,false);
  assert.ok(page.subarray(0,904).every(n=>n===17));
  assert.ok(page.subarray(904).every(n=>n===0));
  set(v,0,3);set(v,4,0);link.access(0,header,true);await write;
});

test('gather splits at sector capacity and validates the whole list before I/O',async()=>{
  const {send,device,link,call,at}=simulator();
  await send(request(2));await call(0x100,[],5);await call(0x101,[16384,16384],1);
  const c=device.clients.get(1),sizes=[];
  link.gather=(id,spans)=>{
    sizes.push(spans.length);
    return Uint8Array.from(spans.flatMap(([p,n])=>Array(n).fill((p-at)/8)));
  };
  const spans=Array.from({length:64},(_,i)=>[at+i*8,4]);
  await assert.rejects(c.readBatch([...spans,[at+16383,2]],()=>{}),/unmapped/);
  assert.deepEqual(sizes,[]);
  const values=[];
  await c.readBatch(spans,(i,b)=>{assert.deepEqual([...b],[i,i,i,i]);values.push(i);});
  assert.deepEqual(sizes,[62,2]);assert.equal(values.length,64);
});

test('Large WebGPU uploads reuse bounded staging and keep queued reads independent',async()=>{
  const {send,device,link,call,at}=simulator();
  await send(request(2));await call(0x100,[],5);await call(0x101,[2*transferLimit,16384],1);
  const c=device.clients.get(1),size=transferLimit+9;
  const seen=[];
  let pattern=13;
  link.read=(id,start,n,target)=>{
    assert.equal(id,1);
    if(!target)return new Uint8Array(n).fill(91);
    assert.equal(target.length,n);
    assert.ok(target.every(v=>v===0));
    seen.push(target.buffer);
    return target.fill(pattern++);
  };
  const upload=()=>c.readBatch([[at,size]],(i,data)=>{
    assert.equal(i,0);assert.equal(data.length,size);
    assert.equal(data[0],pattern-2);assert.equal(data[size-1],pattern-1);
  });
  await upload();
  const retained=await c.read(at,65536);
  await upload();
  assert.equal(seen.length,4);assert.ok(seen.every(b=>b===seen[0]));
  assert.equal(retained[0],91);assert.notEqual(retained.buffer,seen[0]);
  link.gather=(id,spans,target)=>{
    assert.equal(target.buffer,seen[0]);assert.equal(target.length,65536);
    assert.ok(target.every(v=>v===0));return target.fill(71,32768);
  };
  await c.readBatch([[at,32768],[at+65536,32768]],(i,data)=>{
    assert.equal(data.length,32768);assert.equal(data[0],i*71);
  });
  await assert.rejects(c.readBatch([[at,65536]],()=>{throw Error('upload cancelled');}),/cancelled/);
  assert.equal(device.uploadScratch.buffer,seen[0]);
});

test('AIR reuse distinguishes constants, library lifetime and failed compilations',()=>{
  let calls=0;
  const api={memory:{buffer:new ArrayBuffer(256)},reserve:()=>4,result:()=>128,
    compile_with_constants(p,n){
      calls++;
      if(p===99)return 0;
      new Uint8Array(this.memory.buffer)[128]=n?new Uint8Array(this.memory.buffer)[8]:65;
      return 1;
    },textured_stage:()=>0};
  const lib={kind:'library',size:4,next:4,bytes:new Uint8Array(4)};
  const params=Uint8Array.of(66,0);
  const first=compile(api,lib,1,params);
  assert.equal(compile(api,lib,1,params.slice()),first);
  assert.equal(calls,1);
  params[0]=67;
  assert.equal(compile(api,lib,1,params).code,'C');
  assert.notEqual(compile(api,{...lib},1,params),first);
  compile(api,lib,2,params);
  assert.equal(calls,4);
  for(let i=0;i<2;i++)assert.throws(()=>compile(api,lib,99,params),/unsupported AIR/);
  assert.equal(calls,6);
});

test('guest reader can drain every completion wrap, including an eight-byte tail',async()=>{
  const {send,device,call,memory,at}=simulator(),v=view(memory),queue=2**40+1;
  await send(request(2));await call(0x100,[],5);await call(0x101,[16384,16384],1);
  assert.equal(u32(await call(0x103,[queue,at,at+4096,256,256,0],1),0),0);
  const client=device.clients.get(1),q=client.queues.get(queue);
  const events=[op(1029,1,7),op(1025,1,11,2),op(1024,1,7,0,1,0)];
  const base=4096+256;
  for(let offset=0;offset<256;offset+=8){
    memory.fill(255,base,base+264);
    let consumed=256+offset;
    word(v,4096,consumed);word(v,4160,consumed);
    await client.complete(q,events,1);
    const end=u64(v,4096),seen=[];
    assert.ok(end-consumed<=256);
    while(consumed<end){
      const pos=consumed%256,head=base+pos;
      const type=u32(v,head),size=u32(v,head+4);
      // Same minimum record lengths as RgfxReplyReader::drain.
      assert.ok(size%8===0&&size>=(type?16:8)&&pos+size<=256,'invalid header at '+pos);
      if(type)seen.push(memory.slice(head,head+size));
      else assert.equal(size,256-pos);
      consumed+=size;
    }
    assert.equal(consumed,end);
    assert.deepEqual(seen,events);
    assert.equal(u64(v,4104),1);
    assert.equal(v.getBigUint64(base+256,true),0xffffffffffffffffn);
  }
});

test('a ring wrap does not decode stale padding as a 64-bit sequence number',async()=>{
  const {send,call,memory,gpu,at}=simulator(),v=view(memory),queue=2**40+1;
  await send(request(2));await call(0x100,[],5);await call(0x101,[16384,16384],1);
  assert.equal(u32(await call(0x103,[queue,at,at+4096,256,256,0],1),0),0);
  word(v,0,256+56);word(v,64,224);
  set(v,256+224,0);set(v,256+228,32);memory.fill(255,256+232,512);
  const next=view(memory.subarray(256));
  set(next,0,768);set(next,4,56);word(next,8,7);word(next,16,queue);
  word(next,24,71);word(next,32,16);
  memory.set([...op(3),...op(4)],296);
  assert.equal(u32(await call(0,[at]),0),0);
  assert.equal(u64(v,64),312);assert.equal(gpu.count,1);
  assert.equal(u64(v,4096),72);assert.equal(u64(v,4104),7);
});

test('control batches preserve ordering, preflight all headers and only acknowledge their posted prefix',async()=>{
  const {send,device,call,gpu}=simulator();
  await send(request(2));
  assert.equal(u64(await call(3,[],3),56)&2,0);
  device.submitBatch=true;
  assert.equal(u64(await call(3,[],3),56)&2,2);
  await call(0x100,[],5);
  const c=device.clients.get(1),base=2**40,heap=base+1,placed=base+2;
  const make=(type,size,id)=>{
    const bytes=new Uint8Array(size),v=view(bytes);
    set(v,0,type);set(v,4,size);word(v,16,id);
    return bytes;
  };
  const submit=async(...messages)=>{
    const n=messages.reduce((a,b)=>a+b.length,0);
    const packet=new Uint8Array(176+n);
    packet.set(request(4,5,[],1));set(view(packet),36,n);
    let at=176;
    for(const msg of messages){packet.set(msg,at);at+=msg.length;}
    return view((await send(packet)).bytes);
  };
  const h=make(514,48,heap);
  word(view(h),32,4096);await c.commands.control(h);
  const buffer=make(518,56,placed),drop=make(513,24,placed);
  word(view(buffer),24,heap);word(view(buffer),40,1024);
  const other=buffer.slice();word(view(other),24,2*base+1);
  const saved=globalThis.GPUBufferUsage;
  let releases=0;
  try{
    globalThis.GPUBufferUsage={COPY_SRC:1,COPY_DST:2,VERTEX:4,INDEX:8,UNIFORM:16};
    gpu.createBuffer=()=>({destroy:()=>releases++});
    const result=await submit(buffer,drop,buffer);
    assert.equal(u32(result,0),0);assert.equal(u64(result,48),3);
    assert.equal(c.commands.allocated,1024);assert.equal(releases,1);
    for(const invalid of [make(529,24,placed),make(513,32,placed),make(513,24,2*base+1),
        buffer.slice(0,40),other,new Uint8Array(4096)]){
      const rejected=await submit(drop,invalid);
      assert.notEqual(u32(rejected,0),0);
      assert.equal(c.commands.allocated,1024);assert.equal(releases,1);
      assert.equal(c.serial,3);
    }
    const partial=await submit(drop,buffer,buffer);
    assert.equal(u32(partial,0),0);assert.equal(u64(partial,48),2);
    assert.equal(c.serial,5);assert.equal(releases,2);
    device.submitBatch=false;
    assert.notEqual(u32(await submit(drop),0),0);assert.equal(releases,2);
    device.submitBatch=true;
    assert.equal(u64(await submit(drop),48),1);
    assert.equal(c.commands.allocated,0);assert.equal(releases,3);
  }finally{globalThis.GPUBufferUsage=saved;}
});
