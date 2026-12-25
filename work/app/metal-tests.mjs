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

test('MetalDisplay pipelined async presents preserve FIFO order and multi-client tracking',async()=>{
  const savedMap=globalThis.GPUMapMode;
  globalThis.GPUMapMode={READ:1};
  try{
    const shown=[];
    const display=new MetalDisplay(2,2,m=>shown.push({surface:m.surface,swap:m.swap,first:new Uint8Array(m.pixels)[0]}));
    assert.equal(display.noteSurfaceClient(10,1),false);
    assert.equal(display.noteSurfaceClient(10,1),false);
    assert.equal(display.noteSurfaceClient(10,2),true);
    assert.equal(display.multiClientSurfaces.has(10),true);
    assert.equal(display.noteSurfaceClient(11,1),false);
    assert.equal(display.multiClientSurfaces.has(11),false);
    let resolve1;
    const buf1=new Uint8Array(16).fill(0x11),buf2=new Uint8Array(16).fill(0x22);
    let unmapped1=0,released=[];
    const pool={release(b){released.push(b);}};
    const to1={mapAsync:()=>new Promise(r=>{resolve1=r;}),getMappedRange:()=>buf1.buffer,unmap(){unmapped1++;},destroy(){}};
    const to2={mapAsync:()=>Promise.resolve(),getMappedRange:()=>buf2.buffer,unmap(){},destroy(){}};
    const info=surface=>({buffer:{at:0},linear:{offset:0,pitch:8,scanout:'bgra8unorm'},allocation:{refs:1},width:2,height:2,surface});
    display.stageAsync(11,info(11),to1,0,16,null,pool);
    display.stageAsync(12,info(12),to2,0,16,null,pool);
    await Promise.resolve();
    assert.equal(display.present(11),true);
    assert.equal(display.present(12),true);
    assert.equal(shown.length,0);
    resolve1();
    await display.flush();
    assert.deepEqual(shown,[{surface:11,swap:1,first:0x11},{surface:12,swap:2,first:0x22}]);
    assert.equal(unmapped1,1);
    assert.equal(released.length,2);
    assert.equal(display.presentedSurfaces.has(11),true);
    assert.equal(display.presentedSurfaces.has(12),true);
  }finally{globalThis.GPUMapMode=savedMap;}
});

test('GPU-resident display IOSurfaces skip guest round-trips and preserve row padding on flush',async()=>{
  const savedBuf=globalThis.GPUBufferUsage,savedTex=globalThis.GPUTextureUsage,savedMap=globalThis.GPUMapMode;
  globalThis.GPUBufferUsage={COPY_SRC:1,COPY_DST:2,VERTEX:4,INDEX:8,UNIFORM:16,STORAGE:32,MAP_READ:64};
  globalThis.GPUTextureUsage={COPY_SRC:1,COPY_DST:2,TEXTURE_BINDING:4,RENDER_ATTACHMENT:8,STORAGE_BINDING:16};
  globalThis.GPUMapMode={READ:1};
  try{
    let writes=0,reads=0;
    const guest=new Uint8Array(32768);
    // Row 0 padding (bytes 1024..1087) and row 1 padding (bytes 2112..2175) carry guest sentinel bytes.
    guest.fill(0xaa,1024,1088);
    guest.fill(0xbb,2112,2176);
    const shown=[];
    const display=new MetalDisplay(256,2,m=>shown.push({surface:m.surface,swap:m.swap,b0:new Uint8Array(m.pixels)[0]}));
    display.presentedSurfaces.add(77);
    const buffers=new Map();
    const makeBuf=size=>{
      const data=new Uint8Array(size);
      const b={size,data,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST,
        mapAsync:()=>Promise.resolve(),getMappedRange:()=>data.buffer,unmap(){},destroy(){}};
      buffers.set(b,data);
      return b;
    };
    const gpu={
      limits:{maxStorageBufferBindingSize:64<<20},
      createBuffer:({size})=>makeBuf(size),
      createTexture:()=>({destroy(){},createView:()=>({})}),
      createCommandEncoder:()=>{
        const ops=[];
        return {
          copyBufferToBuffer(src,so,dst,doff,n){ops.push(()=>dst.data.set(src.data.subarray(so,so+n),doff));},
          copyTextureToBuffer(src,dst){ops.push(()=>{
            const row=256*4;
            dst.buffer.data.fill(src.texture.pixel,dst.offset,dst.offset+row);
          });},
          copyTextureToTexture(src,dst){ops.push(()=>{dst.texture.pixel=src.texture.pixel;});},
          copyBufferToTexture(){},
          finish:()=>ops
        };
      },
      pushErrorScope(){},popErrorScope:()=>Promise.resolve(null),
      queue:{
        writeBuffer(b,off,data){b.data.set(data,off);},
        submit(list){for(const ops of list)for(const fn of ops)fn();},
        onSubmittedWorkDone:()=>Promise.resolve()
      }
    };
    const device={display,gpuResident:true,profile:{commandMs:0,encodeMs:0,uploadMs:0,waitMs:0,writebackMs:0,submissions:0},
      collectPadding:()=>()=>{}};
    const mem={id:1,device,validate(){},
      read(at,n){reads++;return Promise.resolve(guest.slice(at,at+n));},
      write(at,b){writes++;guest.set(b,at);return Promise.resolve();}};
    const cmd=new MetalCommands(gpu,mem,()=>{});
    const bufId=2**40+1,texId=2**40+2,srcTexId=2**40+3;
    const bObj={kind:'buffer',handle:makeBuf(4096),at:0,size:4096};
    bObj.at=0;
    // Use non-zero guest address 0x1000 so b.at is truthy.
    bObj.at=0;
    const backing=new Uint8Array(32768);
    backing.fill(0xaa,4096+1024,4096+1088);
    backing.fill(0xbb,4096+2112,4096+2176);
    mem.read=(at,n)=>{reads++;return Promise.resolve(backing.slice(at,at+n));};
    mem.write=(at,b)=>{writes++;backing.set(b,at);return Promise.resolve();};
    bObj.at=4096;
    cmd.objects.set(bufId,bObj);
    const dstTex={kind:'texture',size:4096,type:2,slices:1,baseSlice:0,baseMip:0,allocation:{refs:1,format:'bgra8unorm'},
      handle:{pixel:0x55,destroy(){}},width:256,height:2,depth:1,format:'bgra8unorm',bpp:4,
      linear:{id:bufId,offset:0,pitch:1088,surface:77,scanout:'bgra8unorm'},mips:1,aspect:null,samples:1};
    const srcTex={kind:'texture',size:4096,type:2,slices:1,baseSlice:0,baseMip:0,allocation:{refs:1,format:'bgra8unorm'},
      handle:{pixel:0x55,destroy(){}},width:256,height:2,depth:1,format:'bgra8unorm',bpp:4,mips:1,aspect:null,samples:1};
    cmd.objects.set(texId,dstTex);
    cmd.objects.set(srcTexId,srcTex);
    // Blit copyTextureToTexture full-texture (op 12295: srcId, dstId, srcSlice, srcMip, dstSlice, dstMip, sliceCount, mipCount).
    const stream=new Uint8Array([...op(3),...op(12295,srcTexId,texId,0,0,0,0,1,1),...op(4)]);
    await cmd.execute(stream);
    assert.equal(writes,0,'resident display IOSurface must skip guest RAM writeback');
    assert.equal(reads,0,'isolated resident display IOSurface must skip guest RAM upload');
    assert.equal(bObj.gpuResident,true);
    assert.equal(display.present(77),true);
    await display.flush();
    assert.deepEqual(shown,[{surface:77,swap:1,b0:0x55}]);
    // Flush back to guest RAM (e.g. before checkpoint) and confirm pixels updated while row padding survived.
    await cmd.flushResident();
    assert.equal(bObj.gpuResident,false);
    assert.equal(backing[4096],0x55);
    assert.equal(backing[4096+1023],0x55);
    assert.equal(backing[4096+1024],0xaa,'row 0 padding preserved');
    assert.equal(backing[4096+1087],0xaa,'row 0 padding end preserved');
    assert.equal(backing[4096+1088],0x55,'row 1 pixels written');
    assert.equal(backing[4096+2112],0xbb,'row 1 padding preserved');
  }finally{
    globalThis.GPUBufferUsage=savedBuf;globalThis.GPUTextureUsage=savedTex;globalThis.GPUMapMode=savedMap;
  }
});

test('VirtualMetal snapshotState and restoreState round-trip clients, shared events, private buffers and textures',async()=>{
  const savedBuf=globalThis.GPUBufferUsage,savedTex=globalThis.GPUTextureUsage,savedMap=globalThis.GPUMapMode;
  globalThis.GPUBufferUsage={COPY_SRC:1,COPY_DST:2,VERTEX:4,INDEX:8,UNIFORM:16,STORAGE:32,MAP_READ:64};
  globalThis.GPUTextureUsage={COPY_SRC:1,COPY_DST:2,TEXTURE_BINDING:4,RENDER_ATTACHMENT:8,STORAGE_BINDING:16};
  globalThis.GPUMapMode={READ:1};
  try{
    const makeMockGpu=()=>{
      const makeBuf=size=>{
        const data=new Uint8Array(size);
        return {size,data,mapAsync:()=>Promise.resolve(),getMappedRange:()=>data.buffer,unmap(){},destroy(){}};
      };
      const makeTex=desc=>{
        const [w,h,d]=desc.size;
        const data=new Uint8Array(Math.ceil((w*4)/256)*256*h*(d||1));
        return {desc,data,destroy(){},createView:()=>({})};
      };
      return {
        features:new Set(['texture-compression-astc']),
        limits:{maxStorageBufferBindingSize:64<<20,maxTextureDimension2D:8192,maxTextureDimension3D:2048,maxTextureArrayLayers:256},
        createBuffer:({size})=>makeBuf(size),
        createTexture:desc=>makeTex(desc),
        createSampler:desc=>({desc}),
        createCommandEncoder:()=>{
          const ops=[];
          return {
            copyBufferToBuffer(src,so,dst,doff,n){ops.push(()=>dst.data.set(src.data.subarray(so,so+n),doff));},
            copyTextureToBuffer(src,dst){ops.push(()=>dst.buffer.data.set(src.texture.data.subarray(0,dst.buffer.size)));},
            finish:()=>ops,
          };
        },
        queue:{
          writeBuffer(b,off,data){b.data.set(data,off);},
          writeTexture(dst,src){dst.texture.data.set(src.subarray(0,dst.texture.data.length));},
          submit(list){for(const ops of list)for(const fn of ops)fn();},
          onSubmittedWorkDone:()=>Promise.resolve(),
        },
      };
    };

    const sim1=simulator();
    const gpu1=makeMockGpu();
    sim1.device.gpu=gpu1;
    sim1.device.display=new MetalDisplay(4,4,()=>{});
    sim1.device.display.presentedSurfaces.add(55);
    await sim1.send(request(2));
    await sim1.call(0x100,[],5);
    await sim1.call(0x101,[16384,16384],1);
    const c1=sim1.device.clients.get(1);
    c1.commands.gpu=gpu1;
    const base=2**40;
    // Create private buffer (516) and fill its GPU bytes
    const mk=(type,size,id)=>{const b=new Uint8Array(size),v=view(b);set(v,0,type);set(v,4,size);word(v,16,id);return b;};
    const pb=mk(516,40,base+10);word(view(pb),32,16);
    await c1.commands.control(pb,1,0);
    c1.commands.objects.get(base+10).handle.data.set([1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16]);
    // Create private 2x2 bgra8unorm texture (519) and fill its GPU bytes
    const pt=mk(519,104,base+11);
    const ptv=view(pt);
    set(ptv,56,80);set(ptv,60,2);set(ptv,64,2);set(ptv,68,2);set(ptv,72,1);set(ptv,76,1);set(ptv,80,1);set(ptv,84,1);
    await c1.commands.control(pt,2,0);
    c1.commands.objects.get(base+11).handle.data.fill(0x7e);
    // Create shared event (528) and export to a named port
    const ev=mk(528,32,base+12);word(view(ev),24,42);
    await c1.commands.control(ev,3,0);
    const portRep=view((await sim1.send(request(5))).bytes);
    const portName=u64(portRep,48);
    await sim1.call(0x103,[base+1,sim1.at,sim1.at+4096,256,256,0],1);
    await sim1.send(request(6,0,[portName,1,base+12,base+1],1));

    // Create GPU-resident shared buffer (517) and verify snapshotState never calls link.write()
    const sb=mk(517,48,base+13);word(view(sb),32,sim1.at);word(view(sb),40,16);
    await c1.commands.control(sb,4,0);
    const sbObj=c1.commands.objects.get(base+13);
    sbObj.handle.data.fill(0x5a);
    sbObj.gpuResident=true;
    sbObj.gpuResidentSurface=55;
    sbObj.gpuResidentRange=[0,16];
    sbObj.gpuResidentMeta={offset:0,row:16,pitch:16,height:1};
    sbObj.gpuResidentPaddingUntouched=true;
    // Create a heap (514), place a buffer (518) on it, then destroy the heap (orphan dependency!)
    const hp=mk(514,48,base+14);word(view(hp),32,4096);
    await c1.commands.control(hp,5,0);
    const hb=mk(518,56,base+15);word(view(hb),24,base+14);word(view(hb),40,16);
    await c1.commands.control(hb,6,0);
    c1.commands.objects.get(base+15).handle.data.fill(0x3c);
    c1.commands.remove(base+14);
    assert.equal(c1.commands.objects.has(base+14),false);
    let linkWrites=0;
    sim1.link.write=()=>{linkWrites++;throw Error('snapshotState must never touch link.write');};

    const {state,blobs}=await sim1.device.snapshotState();
    assert.equal(linkWrites,0);

    // Restore into a completely fresh VirtualMetal + fresh WebGPU device!
    const sim2=simulator();
    const gpu2=makeMockGpu();
    sim2.device.gpu=gpu2;
    sim2.device.display=new MetalDisplay(4,4,()=>{});
    await sim2.device.restoreState(state,idx=>blobs[idx]);

    const rc1=sim2.device.clients.get(1);
    assert.ok(rc1);
    assert.equal(rc1.open,true);
    assert.equal(rc1.queues.has(base+1),true);
    assert.deepEqual([...rc1.commands.objects.get(base+10).handle.data],[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16]);
    assert.equal(rc1.commands.objects.get(base+11).handle.data[0],0x7e);
    const rEv=rc1.commands.objects.get(base+12);
    assert.equal(rEv.value,42n);
    assert.equal(sim2.device.ports.get(portName),rEv);
    const rSb=rc1.commands.objects.get(base+13);
    assert.equal(rSb.gpuResident,true);
    assert.equal(rSb.gpuResidentSurface,55);
    assert.equal(rSb.handle.data[0],0x5a);
    assert.equal(rc1.commands.objects.has(base+14),false,'orphan heap cleaned up after restore');
    assert.equal(rc1.commands.objects.get(base+15).handle.data[0],0x3c);
    assert.equal(sim2.device.display.presentedSurfaces.has(55),true);
  }finally{
    globalThis.GPUBufferUsage=savedBuf;globalThis.GPUTextureUsage=savedTex;globalThis.GPUMapMode=savedMap;
  }
});

test('Render and Compute encode indirect draws (4106, 4109) and indirect compute dispatches (8206)',async()=>{
  const {Render}=await import('./metal-render.mjs');
  const {Compute}=await import('./metal-compute.mjs');
  const savedBuf=globalThis.GPUBufferUsage,savedTex=globalThis.GPUTextureUsage;
  globalThis.GPUBufferUsage={COPY_SRC:1,COPY_DST:2,VERTEX:4,INDEX:8,UNIFORM:16,STORAGE:32,INDIRECT:256};
  globalThis.GPUTextureUsage={STORAGE_BINDING:8,TEXTURE_BINDING:4,RENDER_ATTACHMENT:16};
  try{
    const calls=[];
    const gpu={
      createBuffer:d=>({size:d.size,usage:d.usage}),
      createBindGroup:d=>d,
      createShaderModule:d=>d,
      createComputePipeline:d=>({getBindGroupLayout:()=>({})}),
      queue:{writeBuffer(){}},
    };
    const encoder={
      copyBufferToBuffer(){},
      beginRenderPass:()=>({
        setPipeline(){},setBindGroup(){},setVertexBuffer(){},setIndexBuffer(b,f,o,s){calls.push(['idx',f,o,s]);},
        drawIndirect(b,o){calls.push(['drawIndirect',b.id,o]);},
        drawIndexedIndirect(b,o){calls.push(['drawIndexedIndirect',b.id,o]);},
        end(){},
      }),
      beginComputePass:()=>({
        setPipeline(){},setBindGroup(){},
        dispatchWorkgroupsIndirect(b,o){calls.push(['dispatchIndirect',b.id,o]);},
        end(){},
      }),
    };
    const vbuf={kind:'buffer',id:10,size:256,handle:{id:10}};
    const ibuf={kind:'buffer',id:11,size:128,handle:{id:11}};
    const argbuf={kind:'buffer',id:12,size:64,handle:{id:12}};
    const target={kind:'texture',width:16,height:16,depth:1,mips:1,slices:1,samples:1,format:'rgba8unorm',glass:true,handle:{createView:()=>({})}};
    const src={kind:'texture',width:16,height:16,depth:1,mips:1,slices:1,samples:1,format:'rgba8unorm',glass:true,handle:{createView:()=>({})}};
    const smp={kind:'sampler',normalized:true,state:{}};
    const pipe={kind:'pipeline',format:'rgba8unorm',samples:1,fixed:true,depthFormat:null,bindings:[0],buffers:[{arrayStride:16}],
      pipeline:{getBindGroupLayout:()=>({})},descriptor:{},variants:new Map()};
    const objects=new Map([[1,target],[2,src],[3,smp],[10,vbuf],[11,ibuf],[12,argbuf],[20,pipe]]);
    const cmd={gpu,objects,log(){}};
    const get=(id)=>objects.get(id).handle;

    // Build minimal 1-color render pass descriptor (152 + 88 = 240 bytes)
    const rp=new Uint8Array(240),rpv=new DataView(rp.buffer);
    rpv.setUint32(0,1,true);
    rpv.setBigUint64(152,1n,true);
    rpv.setUint32(152+52,1,true); // storeOp=store
    const render=new Render(rpv,cmd,get,encoder,[],()=>{},()=>{});
    render.pipeline=pipe;
    render.vertex.set(0,[10,0]);
    render.vertex.set(2,[10,0]);
    render.fragment.set(1,[10,0]);

    // 4106: drawPrimitivesIndirect(triangle=3, argbuf=12, offset=16)
    const d1=new Uint8Array(24),d1v=new DataView(d1.buffer);
    d1v.setBigUint64(0,3n,true);d1v.setBigUint64(8,12n,true);d1v.setBigUint64(16,16n,true);
    render.op(4106,d1v);

    // 4109: drawIndexedPrimitivesIndirect(triangle=3, uint32=1, ibuf=11, ioff=8, argbuf=12, aoff=32)
    const d2=new Uint8Array(48),d2v=new DataView(d2.buffer);
    d2v.setBigUint64(0,3n,true);d2v.setBigUint64(8,1n,true);d2v.setBigUint64(16,11n,true);
    d2v.setBigUint64(24,8n,true);d2v.setBigUint64(32,12n,true);d2v.setBigUint64(40,32n,true);
    render.op(4109,d2v);
    render.end();

    assert.deepEqual(calls[0],['drawIndirect',12,16]);
    assert.deepEqual(calls[1],['idx','uint32',8,120]);
    assert.deepEqual(calls[2],['drawIndexedIndirect',12,32]);

    // 8206: dispatchThreadgroupsIndirect(argbuf=12, offset=4, 8, 8, 1)
    const kernel={kind:'compute',code:'fn airImage(p:vec2u){}',limit:256,luma:0,tile:0,uniformBytes:16,sources:1,formats:new Map()};
    objects.set(30,kernel);
    const comp=new Compute(new DataView(new ArrayBuffer(0)),cmd,get,encoder,[],()=>{},()=>{});
    comp.kernel=kernel;
    comp.buffers[0]=[10,0];
    comp.textures[0]=target;
    comp.textures[1]=src;
    comp.samplers[0]=smp;
    const c1=new Uint8Array(40),c1v=new DataView(c1.buffer);
    c1v.setBigUint64(0,12n,true);c1v.setBigUint64(8,4n,true);
    c1v.setBigUint64(16,8n,true);c1v.setBigUint64(24,8n,true);c1v.setBigUint64(32,1n,true);
    comp.op(8206,c1v);
    assert.deepEqual(calls[3],['dispatchIndirect',12,4]);
  }finally{
    globalThis.GPUBufferUsage=savedBuf;globalThis.GPUTextureUsage=savedTex;
  }
});

test('multisampled depth resolve (descriptor + 4127 + 4152) and store action options validate and execute cleanly',async()=>{
  const {Render}=await import('./metal-render.mjs');
  const {effectiveMetalFlags}=await import('./guest-metal.mjs');
  assert.ok(effectiveMetalFlags({supportsRenderBox:false},true).includes('RB_DISABLE_GPU=1'));
  assert.ok(!effectiveMetalFlags({supportsRenderBox:true},true).includes('RB_DISABLE_GPU=1'));
  assert.ok(effectiveMetalFlags({supportsRenderBox:true},false).includes('RB_DISABLE_GPU=1'));

  const passes=[],shaders=[],synced=[];
  const gpu={
    createShaderModule:(d)=>{shaders.push(d.code);return {code:d.code};},
    createRenderPipeline:(d)=>({desc:d,getBindGroupLayout:()=>({})}),
    createBindGroup:(d)=>d,
  };
  const encoder={
    beginRenderPass:(d)=>{
      const p={desc:d,draws:0,setPipeline(){},setBindGroup(){},draw(n){this.draws+=n;},end(){}};
      passes.push(p);
      return p;
    },
  };
  const msDepth={kind:'texture',aspect:true,format:'depth32float-stencil8',samples:4,width:32,height:32,mips:1,slices:1,
    handle:{createView:(opts)=>({id:'msDepth',opts})}};
  const resDepth={kind:'texture',aspect:true,format:'depth32float-stencil8',samples:1,width:32,height:32,mips:1,slices:1,
    handle:{createView:(opts)=>({id:'resDepth',opts})}};
  const colorTex={kind:'texture',format:'rgba8unorm',samples:4,width:32,height:32,mips:1,slices:1,
    handle:{createView:()=>({id:'msColor'})}};
  const objects=new Map([[1,colorTex],[2,msDepth],[3,resDepth]]);
  const cmd={gpu,objects,log(){}};

  // Render pass with 1 color + MSAA depth resolve (store=2, filter=1 Min)
  const rp=new Uint8Array(240),rpv=new DataView(rp.buffer);
  rpv.setUint32(0,1,true);
  rpv.setBigUint64(24,2n,true); // depth texture
  rpv.setBigUint64(32,3n,true); // depth resolve texture
  rpv.setFloat64(40,1.0,true);  // clear depth
  rpv.setUint32(48,2,true);     // load=clear
  rpv.setUint32(52,2,true);     // store=MTLStoreActionMultisampleResolve
  rpv.setUint32(84,1,true);     // filter=Min
  rpv.setBigUint64(152,1n,true);
  rpv.setUint32(152+52,1,true);

  const render=new Render(rpv,cmd,()=>({}),encoder,[],(t,w)=>synced.push([t,w]),()=>{});
  // Test store action options (4129, 4131, 4175) and dynamic 4127/4152 update
  const opt8=new Uint8Array(8),opt16=new Uint8Array(16);
  render.op(4129,new DataView(opt8.buffer));
  render.op(4175,new DataView(opt8.buffer));
  render.op(4131,new DataView(opt16.buffer));
  const sa=new Uint8Array(8);new DataView(sa.buffer).setBigUint64(0,3n,true);
  render.op(4127,new DataView(sa.buffer));
  const dr=new Uint8Array(40);new DataView(dr.buffer).setBigUint64(0,3n,true);
  render.op(4152,new DataView(dr.buffer));
  render.end();

  assert.equal(passes.length,2,'main pass + MSAA depth resolve pass');
  assert.equal(passes[1].draws,3);
  assert.ok(shaders[0].includes('texture_depth_multisampled_2d')&&shaders[0].includes('min('));
  assert.ok(synced.some(([t,w])=>t===resDepth&&w===true));
});

test('MetalCommands pools transient uniform buffers and framebuffer copy textures across submissions',()=>{
  const savedBuf=globalThis.GPUBufferUsage,savedTex=globalThis.GPUTextureUsage;
  globalThis.GPUBufferUsage={COPY_SRC:1,COPY_DST:2,VERTEX:4,INDEX:8,UNIFORM:16,STORAGE:32,MAP_READ:64};
  globalThis.GPUTextureUsage={COPY_SRC:1,COPY_DST:2,TEXTURE_BINDING:4,RENDER_ATTACHMENT:8,STORAGE_BINDING:16};
  try{
    let createdBuf=0,destroyedBuf=0,createdTex=0,destroyedTex=0;
    const gpu={
      createBuffer(desc){createdBuf++;return {size:desc.size,usage:desc.usage,destroy(){destroyedBuf++;}};},
      createTexture(desc){createdTex++;return {desc,destroy(){destroyedTex++;}};},
    };
    const profile={};
    const cmd=new MetalCommands(gpu,{device:{profile}},()=>{},null);
    const u1=cmd.takeUniform(512);
    const t1=cmd.takeFbCopy('rgba16float',750,1624,8);
    assert.equal(createdBuf,1);assert.equal(createdTex,1);
    cmd.releaseTransient(u1);
    cmd.releaseTransient(t1);
    assert.equal(destroyedBuf,0);assert.equal(destroyedTex,0);
    const u2=cmd.takeUniform(512);
    const t2=cmd.takeFbCopy('rgba16float',750,1624,8);
    assert.strictEqual(u2,u1,'reused pooled uniform buffer');
    assert.strictEqual(t2,t1,'reused pooled framebuffer copy texture');
    assert.equal(profile.recycledUniforms,1);
    assert.equal(profile.recycledFbCopies,1);
    cmd.releaseTransient(u2);
    cmd.releaseTransient(t2);
    cmd.close();
    assert.equal(destroyedBuf,1,'pool disposed on close');
    assert.equal(destroyedTex,1,'fb pool disposed on close');
  }finally{globalThis.GPUBufferUsage=savedBuf;globalThis.GPUTextureUsage=savedTex;}
});

test('DirectMetalRam self-verifies SAB reads/writes, invalidates on evictGen/zero/close, and falls back on mismatch',async()=>{
  const ram=new SharedArrayBuffer(64*4096);
  const ramBytes=new Uint8Array(ram);
  const evict=new Int32Array(new SharedArrayBuffer(4));
  // Place region 1 pages 0..3 at physical PFNs [10, 12, 15, 20]
  const pfnMap=[10,12,15,20];
  for(let p=0;p<pfnMap.length;p++){
    for(let i=0;i<4096;i++)ramBytes[pfnMap[p]*4096+i]=((p+1)*37+i)&255;
  }
  const mailboxCalls=[];
  const logs=[];
  const link=new MetalLink({profile:null},s=>logs.push(s));
  link.enableDirectRam(true);
  link.attachDirectRam(ram,evict);
  link.post=async(code,data,id,at,target)=>{
    mailboxCalls.push({code,id,at});
    if(code===12){
      const out=new Uint8Array(data*4),dv=new DataView(out.buffer);
      const startP=at>>>12;
      for(let i=0;i<data;i++)dv.setUint32(i*4,pfnMap[startP+i]||0,true);
      return out;
    }
    if(code===2){
      const out=target??new Uint8Array(data);
      for(let i=0;i<data;i++){
        const pos=at+i;
        out[i]=ramBytes[pfnMap[pos>>>12]*4096+(pos&4095)];
      }
      return out;
    }
    if(code===8){
      Atomics.add(evict,0,1);
      return new Uint8Array(0);
    }
    return new Uint8Array(0);
  };
  // 1. First non-zero read self-verifies via op 12 + op 2
  const r0=await link.read(1,0,32);
  assert.equal(link.directVerified,true);
  assert.deepEqual(r0,ramBytes.slice(10*4096,10*4096+32));
  const callsAfterVerify=mailboxCalls.length;
  // 2. Subsequent read across cached page 0 uses ZERO mailbox calls
  const r1=await link.read(1,64,128);
  assert.equal(mailboxCalls.length,callsAfterVerify);
  assert.deepEqual(r1,ramBytes.slice(10*4096+64,10*4096+192));
  assert.equal(link.directStats.readHits,1);
  // 3. Cross-page gather resolves pages 1..2 once and copies directly
  const g0=await link.gather(1,[[4090,12],[8190,10]]);
  assert.equal(g0.length,22);
  assert.equal(link.directStats.gatherHits,1);
  assert.deepEqual(g0.subarray(0,6),ramBytes.slice(10*4096+4090,10*4096+4096));
  assert.deepEqual(g0.subarray(6,12),ramBytes.slice(12*4096,12*4096+6));
  // 4. Direct write updates SAB directly with zero op=3 mailbox calls
  const callsBeforeWrite=mailboxCalls.length;
  const payload=new Uint8Array([0xde,0xad,0xbe,0xef,0x42,0x99]);
  await link.write(1,4094,payload);
  assert.equal(mailboxCalls.length,callsBeforeWrite);
  assert.equal(link.directStats.writeHits,1);
  assert.deepEqual(ramBytes.slice(10*4096+4094,10*4096+4096),new Uint8Array([0xde,0xad]));
  assert.deepEqual(ramBytes.slice(12*4096,12*4096+4),new Uint8Array([0xbe,0xef,0x42,0x99]));
  // 5. Direct row-gap read uses zero op=10 mailbox calls
  const callsBeforeRow=mailboxCalls.length;
  const rg=await link.readRowGaps(1,16,4,32,3,12);
  assert.equal(mailboxCalls.length,callsBeforeRow);
  assert.equal(link.directStats.rowHits,1);
  assert.deepEqual(rg.subarray(0,4),ramBytes.slice(10*4096+16,10*4096+20));
  // 6. Kernel eviction generation bump clears PFN table and re-queries op=12
  Atomics.add(evict,0,1);
  const callsBeforeEvict=mailboxCalls.length;
  await link.read(1,0,16);
  assert.equal(link.directStats.evictions,1);
  assert.equal(mailboxCalls.length,callsBeforeEvict+1);
  assert.equal(mailboxCalls.at(-1).code,12);
  // 7. zero() scrubs cached <= 512 KiB ranges directly in-place (zero op=8 mailbox calls,
  //    zero evictions), falls back to op=8 for uncached/>512 KiB ranges while preserving
  //    untouched clients when evictGen advances by exact chunk count, catches concurrent
  //    external eviction, and close() deletes client.
  await link.read(2,0,16);
  const c2PfnBefore=link.pfnTables.get(2)[0];
  assert.ok(c2PfnBefore>0);
  const callsBeforeDirectZero=mailboxCalls.length;
  await link.zero(1,0,4096);
  assert.equal(mailboxCalls.length,callsBeforeDirectZero,'in-place Direct-RAM zero avoids op=8 mailbox');
  assert.equal(link.directStats.zeroDirectHits,1);
  assert.equal(ramBytes[10*4096],0,'page 0 scrubbed to zero directly in SAB');
  assert.equal(ramBytes[10*4096+4095],0);
  // Uncached range -> op=8 path clears only client 1 PFN range and preserves client 2 PFN
  link.pfnTables.get(1)[0]=0;
  await link.zero(1,0,4096);
  assert.equal(mailboxCalls.length,callsBeforeDirectZero+1);
  assert.equal(mailboxCalls.at(-1).code,8);
  assert.equal(link.pfnTables.get(1)[0],0);
  assert.equal(link.pfnTables.get(2)[0],c2PfnBefore,'untouched client PFN preserved across own zero()');
  // Concurrent external eviction during op=8 zero() MUST invalidate all tables on next access
  link.pfnTables.get(1)[1]=0;
  const origPost=link.post;
  link.post=async(code,data,id,at,target)=>{
    if(code===8)Atomics.add(evict,0,1); // simulate concurrent external shmem_undo_range
    return origPost(code,data,id,at,target);
  };
  await link.zero(1,4096,4096);
  link.post=origPost;
  const evBefore=link.directStats.evictions;
  await link.read(2,0,16);
  assert.equal(link.directStats.evictions,evBefore+1,'concurrent external eviction caught');
  await link.close(1);
  assert.equal(link.pfnTables.has(1),false);
  // 8. Mismatched PFN triggers permanent safe mailbox fallback
  const badLink=new MetalLink({profile:null},()=>{});
  badLink.enableDirectRam(true);
  badLink.attachDirectRam(ram,evict);
  badLink.post=async(code,data)=>{
    if(code===12){const o=new Uint8Array(data*4);new DataView(o.buffer).setUint32(0,30,true);return o;}
    return new Uint8Array([1,2,3,4,5,6,7,8]);
  };
  const fallbackRes=await badLink.read(1,0,8);
  assert.deepEqual(fallbackRes,new Uint8Array([1,2,3,4,5,6,7,8]));
  assert.equal(badLink.directFailed,true);
  assert.equal(badLink.directActive,false);
});

test('VideoToolbox RGFX op 541 + op 9 + op 16384/16385 decodes Annex-B streams to NV12 WebGPU textures',async()=>{
  const {writeVideoCaps,RGFX_VIDEO_CODEC_H264,RGFX_VIDEO_DECODE}=await import('../unkernel-lab/webcodecs-video.mjs');
  const {createVideoSession,VideoPass}=await import('./metal-video.mjs');
  const {gpuView}=await import('./metal-view.mjs');
  // 1. Verify RgfxVideoCaps serialization inside IGDV record
  const rec=new Uint8Array(48+11672+1552);
  const rv=new DataView(rec.buffer);
  rv.setUint32(0,0x56444749,true);rv.setUint32(4,3,true);
  rv.setUint32(36,11672,true);rv.setUint32(40,1552,true);
  assert.equal(writeVideoCaps(rec,{supported:true,h264:true,hevc:true}),2);
  const vbase=48+11672;
  assert.equal(rv.getUint32(vbase,true),1,'video caps version');
  assert.equal(rv.getUint32(vbase+4,true),2,'codec_count');
  assert.equal(rv.getUint32(vbase+8,true),RGFX_VIDEO_CODEC_H264);
  assert.equal(rv.getUint32(vbase+12,true),RGFX_VIDEO_DECODE);
  // 2. Verify createVideoSession + VideoPass op 16384 writes Y and UV planes
  const writes=[];
  const decodedCalls=[];
  const gpu={queue:{writeTexture(dst,data,layout,size){writes.push({dst,data:new Uint8Array(data),layout,size});}}};
  const bitstream=new Uint8Array([0,0,0,1,0x65,0x88,0x84,0x21]);
  const spsPps=new Uint8Array([0,0,0,1,0x67,0x64,0x00,0x1f,0,0,0,1,0x68,0xee,0x3c,0x80]);
  const objects=new Map();
  objects.set(10,{kind:'buffer',at:4096,size:1024});
  objects.set(11,{kind:'texture',format:'r8unorm',width:16,height:16,handle:'lumaTex',baseMip:0,baseSlice:0});
  objects.set(12,{kind:'texture',format:'rg8unorm',width:8,height:8,handle:'chromaTex',baseMip:0,baseSlice:0});
  const cmd={
    gpu,objects,log:()=>{},
    memory:{
      async read(at,n){assert.equal(at,4096);assert.equal(n,bitstream.length);return bitstream;},
      device:{
        videoSessionFactory(codec){
          return {
            codec,
            async decode(bs,ps){
              decodedCalls.push({codec,bs:Array.from(bs),ps:Array.from(ps)});
              return {
                width:16,height:16,yStride:16,uvStride:16,
                yPlane:new Uint8Array(256).fill(0x80),
                uvPlane:new Uint8Array(128).fill(0x40),
              };
            },
            close(){},
          };
        },
      },
    },
  };
  const createBuf=new Uint8Array(32),cv=new DataView(createBuf.buffer);
  cv.setUint32(0,541,true);cv.setBigUint64(16,100n,true);
  cv.setUint32(24,1,true);cv.setUint32(28,1,true);
  createVideoSession(cmd,100,cv);
  assert.equal(objects.get(100)?.kind,'videoSession');
  const passBuf=new Uint8Array(8);new DataView(passBuf.buffer).setBigUint64(0,100n,true);
  const synced=[];
  const vp=new VideoPass(new DataView(passBuf.buffer),cmd,(t,w)=>synced.push([t.handle,w]));
  const opBuf=new Uint8Array(48+spsPps.length),ov=new DataView(opBuf.buffer);
  ov.setBigUint64(0,10n,true);ov.setBigUint64(8,0n,true);ov.setBigUint64(16,BigInt(bitstream.length),true);
  ov.setBigUint64(24,11n,true);ov.setBigUint64(32,12n,true);ov.setUint32(40,spsPps.length,true);
  opBuf.set(spsPps,48);
  await vp.op(16384,ov);
  assert.equal(decodedCalls.length,1);
  assert.equal(writes.length,2);
  assert.equal(writes[0].dst.texture,'lumaTex');assert.equal(writes[0].data[0],0x80);
  assert.equal(writes[1].dst.texture,'chromaTex');assert.equal(writes[1].data[0],0x40);
  assert.deepEqual(synced,[['lumaTex',true],['chromaTex',true]]);
  // 3. Verify fullDimension gpuView for cube / 2d-array / 3d textures
  const viewCalls=[];
  const fakeTex={handle:{createView(o){viewCalls.push(o);return o;}}};
  gpuView({...fakeTex,format:'rgba8unorm',type:5,mips:1,slices:6,volume:false},0,1,0,true);
  gpuView({...fakeTex,format:'rgba8unorm',type:3,mips:1,slices:4,volume:false},0,1,0,true);
  gpuView({...fakeTex,format:'rgba8unorm',type:7,mips:1,slices:1,volume:true},0,1,0,true);
  assert.equal(viewCalls[0].dimension,'cube');assert.equal(viewCalls[0].arrayLayerCount,6);
  assert.equal(viewCalls[1].dimension,'2d-array');assert.equal(viewCalls[1].arrayLayerCount,4);
  assert.equal(viewCalls[2].dimension,'3d');
});

test('DirectMetalRam.readBatchDirect streams contiguous SAB views zero-copy and falls back cleanly on SAB rejection or eviction',async()=>{
  const ram=new Uint8Array(new SharedArrayBuffer(4096*32));
  const evict=new Int32Array(new SharedArrayBuffer(4));
  // Page 4, 5 contiguous; page 9 non-contiguous
  for(let i=0;i<8192;i++)ram[4*4096+i]=(i*7+3)&255;
  for(let i=0;i<4096;i++)ram[9*4096+i]=(i*13+5)&255;
  const link=new MetalLink({profile:null},()=>{});
  link.enableDirectRam(true);
  link.attachDirectRam(ram,evict);
  link.post=async(code,data,id,at)=>{
    if(code===12){
      const pfns=[4,5,9];
      const base=at>>>12;
      const o=new Uint8Array(data*4),v=new DataView(o.buffer);
      for(let i=0;i<data;i++)v.setUint32(i*4,pfns[base+i]||0,true);
      return o;
    }
    if(code===2)return ram.slice(4*4096,4*4096+8);
    throw new Error('unexpected mailbox '+code);
  };
  await link.read(1,0,8); // self-verify
  assert.equal(link.directActive,true);
  // 1. Contiguous 2-page span -> zero-copy SharedArrayBuffer view directly into consume()
  const received=[];
  const ok1=await link.readBatchDirect(1,[[16,6000]],(idx,chunk)=>{
    received.push({shared:chunk.buffer===ram.buffer,len:chunk.length,b0:chunk[0],bEnd:chunk[chunk.length-1],idx});
  });
  assert.equal(ok1,true);
  assert.equal(received.length,1);
  assert.equal(received[0].shared,true,'contiguous span passes zero-copy SAB subarray');
  assert.equal(received[0].len,6000);
  assert.equal(received[0].b0,ram[4*4096+16]);
  assert.equal(received[0].bEnd,ram[4*4096+16+5999]);
  assert.equal(link.directStats.zeroCopyHits,1);
  // 2. Non-contiguous span crossing page 5 -> page 9 -> pooled non-SAB scratch copy
  const received2=[];
  const ok2=await link.readBatchDirect(1,[[4096+4000,200]],(idx,chunk)=>{
    received2.push({shared:chunk.buffer===ram.buffer,len:chunk.length,first:chunk[0],after:chunk[96]});
  });
  assert.equal(ok2,true);
  assert.equal(received2[0].shared,false,'non-contiguous span uses pooled non-SAB scratch');
  assert.equal(received2[0].first,ram[5*4096+4000]);
  assert.equal(received2[0].after,ram[9*4096+0]);
  assert.equal(link.directStats.pooledHits,1);
  // 3. Simulated browser TypeError rejecting SharedArrayBuffer in writeBuffer -> auto-downgrades to pooled non-SAB
  let sawSabThrow=false;
  const received3=[];
  const ok3=await link.readBatchDirect(1,[[0,64]],(idx,chunk)=>{
    if(chunk.buffer instanceof SharedArrayBuffer){sawSabThrow=true;throw new TypeError('SharedArrayBuffer not allowed');}
    received3.push(new Uint8Array(chunk));
  });
  assert.equal(ok3,true);
  assert.equal(sawSabThrow,true);
  assert.equal(link._sabWriteOk,false);
  assert.equal(received3.length,1);
  assert.deepEqual(received3[0],ram.slice(4*4096,4*4096+64));
  // 4. Concurrent eviction during consume() -> re-reads safely via mailbox fallback
  let mailboxFallbackUsed=false;
  link._sabWriteOk=true;
  const origPost=link.post;
  link.post=async(code,data,cid,at)=>{
    if(code===2){mailboxFallbackUsed=true;return ram.slice(4*4096+at,4*4096+at+data);}
    return origPost(code,data,cid,at);
  };
  let calls4=0;
  const ok4=await link.readBatchDirect(1,[[0,32]],()=>{
    calls4++;
    if(calls4===1)Atomics.add(evict,0,1);
  });
  assert.equal(ok4,true);
  assert.equal(mailboxFallbackUsed,true,'mid-upload eviction triggers safe mailbox re-read');
  assert.equal(calls4,2);
});

test('10-bit P010 HEVC VideoToolbox caps, plane conversion, and r16unorm/rg16unorm VideoPass upload',async()=>{
  const {writeVideoCaps,convertFrameBufferToP010,RGFX_VIDEO_CODEC_HEVC,RGFX_VIDEO_HEVC_MAIN,RGFX_VIDEO_HEVC_MAIN_10,RGFX_VIDEO_FORMAT_NV12,RGFX_VIDEO_FORMAT_P010}=await import('../unkernel-lab/webcodecs-video.mjs');
  const {createVideoSession,VideoPass}=await import('./metal-video.mjs');
  // 1. writeVideoCaps advertises Main10 + P010 when p010 is enabled
  const rec=new Uint8Array(48+11672+1552);
  const rv=new DataView(rec.buffer);
  rv.setUint32(0,0x56444749,true);rv.setUint32(4,3,true);
  rv.setUint32(36,11672,true);rv.setUint32(40,1552,true);
  assert.equal(writeVideoCaps(rec,{supported:true,h264:true,hevc:true,hevc10:true,p010:true}),2);
  const hevcEntry=48+11672+8+48;
  assert.equal(rv.getUint32(hevcEntry,true),RGFX_VIDEO_CODEC_HEVC);
  assert.equal(rv.getUint32(hevcEntry+8,true),RGFX_VIDEO_HEVC_MAIN|RGFX_VIDEO_HEVC_MAIN_10);
  assert.equal(rv.getUint32(hevcEntry+40,true),RGFX_VIDEO_FORMAT_NV12|RGFX_VIDEO_FORMAT_P010);
  // 2. convertFrameBufferToP010 packs planar I420P10 (10-bit LSB) to P010 (10-bit MSB << 6)
  const raw=new Uint8Array(4*4*2+2*2*2+2*2*2);
  const u16=new Uint16Array(raw.buffer);
  for(let i=0;i<16;i++)u16[i]=512; // Y = mid-gray 10-bit
  for(let i=0;i<4;i++)u16[16+i]=256; // U
  for(let i=0;i<4;i++)u16[20+i]=768; // V
  const p010=convertFrameBufferToP010('I420P10',4,4,raw,[{offset:0,stride:8},{offset:32,stride:4},{offset:40,stride:4}]);
  assert.equal(new Uint16Array(p010.yPlane.buffer)[0],512<<6);
  const uv16=new Uint16Array(p010.uvPlane.buffer);
  assert.equal(uv16[0],256<<6);assert.equal(uv16[1],768<<6);
  // 3. VideoPass uploads 10-bit P010 to r16unorm + rg16unorm textures
  const writes=[];
  let sawDeep=false;
  const objects=new Map();
  objects.set(10,{kind:'buffer',at:4096,size:64});
  objects.set(11,{kind:'texture',format:'r16unorm',width:4,height:4,handle:'y16',baseMip:0,baseSlice:0});
  objects.set(12,{kind:'texture',format:'rg16unorm',width:2,height:2,handle:'uv16',baseMip:0,baseSlice:0});
  const cmd={
    gpu:{queue:{writeTexture(dst,data,layout,size){writes.push({dst,len:data.byteLength,layout,size});}}},
    objects,log:()=>{},
    memory:{
      async read(){return new Uint8Array([0,0,0,1,0x26,0x01]);},
      device:{videoSessionFactory(codec){return {codec,async decode(bs,ps,opts){sawDeep=!!opts?.deep;return p010;},close(){}};}}
    },
  };
  const cb=new Uint8Array(32),cv=new DataView(cb.buffer);
  cv.setUint32(0,541,true);cv.setBigUint64(16,100n,true);cv.setUint32(24,2,true);cv.setUint32(28,1,true);
  createVideoSession(cmd,100,cv);
  const pb=new Uint8Array(8);new DataView(pb.buffer).setBigUint64(0,100n,true);
  const vp=new VideoPass(new DataView(pb.buffer),cmd,()=>{});
  const ob=new Uint8Array(48),ov=new DataView(ob.buffer);
  ov.setBigUint64(0,10n,true);ov.setBigUint64(16,6n,true);ov.setBigUint64(24,11n,true);ov.setBigUint64(32,12n,true);
  await vp.op(16385,ov);
  assert.equal(sawDeep,true,'VideoPass requests deep P010 decode for r16unorm/rg16unorm targets');
  assert.equal(writes.length,2);
  assert.equal(writes[0].dst.texture,'y16');assert.equal(writes[0].layout.bytesPerRow,8);
  assert.equal(writes[1].dst.texture,'uv16');assert.equal(writes[1].layout.bytesPerRow,8);
});

test('Generic compute OPFS shader cache, indirect dispatch (8206), and storage buffer limit validation',async()=>{
  const {setShaderCache,compileGeneric}=await import('./metal-pipeline.mjs');
  const {Compute}=await import('./metal-compute.mjs');
  const wgsl='//META {"buffers":[[0,1]],"readTex":[],"writeTex":[],"samplers":[],"hasTg":false}\n@group(0) @binding(127) var<uniform> metalGrid:vec4u;\n@group(0) @binding(0) var<storage,read_write> buf0:array<u32>;\n@compute @workgroup_size(__WG_X__,__WG_Y__,__WG_Z__) fn main(){}';
  const encoded=new TextEncoder().encode(wgsl);
  const mem=new WebAssembly.Memory({initial:2});
  let compileCalls=0;
  const api={
    memory:mem,
    reserve:()=>64,
    result:()=>4096,
    compile_generic_compute:()=>{
      compileCalls++;
      new Uint8Array(mem.buffer,4096,encoded.length).set(encoded);
      return encoded.length;
    },
  };
  const diskStore=new Map();
  const fakeDisk={
    hashBytes:b=>'h'+b.length+':'+b[0],
    get:k=>diskStore.get(k),
    put:(k,v)=>diskStore.set(k,v),
  };
  setShaderCache(api,fakeDisk);
  const lib={kind:'library',size:16,next:16,bytes:new Uint8Array(16).fill(7)};
  const r1=compileGeneric(api,lib,'particle_kernel');
  assert.equal(compileCalls,1);
  assert.equal(r1.code,wgsl);
  // Fresh library object with identical bytes -> hits OPFS disk cache with 0 Wasm compiler calls
  const lib2={kind:'library',size:16,next:16,bytes:new Uint8Array(16).fill(7)};
  const r2=compileGeneric(api,lib2,'particle_kernel');
  assert.equal(compileCalls,1,'generic compute shader hit OPFS disk cache');
  assert.equal(r2.code,wgsl);
  // Indirect compute dispatch (op 8206) for generic compute pipeline
  const dispatches=[];
  const gpu={
    limits:{maxStorageBuffersPerShaderStage:8},
    queue:{writeBuffer(){}},
    createShaderModule:d=>d,
    createComputePipeline:()=>({getBindGroupLayout:()=>({})}),
    createBindGroup:d=>d,
  };
  const encoder={
    beginComputePass:()=>({
      setPipeline(){},
      setBindGroup(){},
      dispatchWorkgroupsIndirect(buf,off){dispatches.push({buf,off});},
      end(){},
    }),
  };
  const objects=new Map();
  objects.set(1,{kind:'compute',code:wgsl.slice(wgsl.indexOf('\n')+1),limit:256,luma:0,tile:0,
    generic:{buffers:[[0,1]],readTex:[],writeTex:[],samplers:[],hasTg:false},formats:new Map()});
  objects.set(2,{kind:'buffer',size:1024});
  objects.set(3,{kind:'buffer',size:64});
  const cmd={gpu,objects,log:()=>{},takeUniform:()=>'uniBuf'};
  const comp=new Compute(new DataView(new ArrayBuffer(0)),cmd,(id)=>'gpuBuf'+id,encoder,[],()=>{},()=>{});
  const setPipe=new DataView(new ArrayBuffer(8));setPipe.setBigUint64(0,1n,true);
  comp.op(8192,setPipe);
  const setBuf=new DataView(new ArrayBuffer(32));
  setBuf.setBigUint64(0,0n,true);setBuf.setBigUint64(8,1n,true);setBuf.setBigUint64(16,2n,true);setBuf.setBigUint64(24,0n,true);
  comp.op(8195,setBuf);
  const ind=new DataView(new ArrayBuffer(40));
  ind.setBigUint64(0,3n,true);ind.setBigUint64(8,16n,true);
  ind.setBigUint64(16,64n,true);ind.setBigUint64(24,1n,true);ind.setBigUint64(32,1n,true);
  comp.op(8206,ind);
  assert.deepEqual(dispatches,[{buf:'gpuBuf3',off:16}]);
});

test('Format 542 (_RB4) resolves to rgba16float in render pipelines while rejecting private 519 textures',async()=>{
  const {texture}=await import('./metal-pipeline.mjs');
  const v=new DataView(new ArrayBuffer(104));
  v.setUint32(56,542,true); // pixelFormat = 542
  v.setUint32(60,2,true);   // 2D
  v.setUint32(64,64,true);  // width
  v.setUint32(68,64,true);  // height
  v.setUint32(72,1,true);   // depth
  v.setUint32(76,1,true);   // mips
  v.setUint32(80,1,true);   // layers
  v.setUint32(84,1,true);   // samples
  const fakeCmd={gpu:{features:new Set(),limits:{maxTextureDimension3D:2048,maxTextureArrayLayers:256}},objects:new Map(),allocated:0,capacity:1<<24};
  assert.throws(()=>texture(fakeCmd,1,v,519),/texture size or format 542/);
});

test('Generic AIR->WGSL render pipeline caches in OPFS, supports instancing, comparison samplers and MRT',async()=>{
  const {pipeline,sampler,setShaderCache}=await import('./metal-pipeline.mjs');
  const mem=new WebAssembly.Memory({initial:2});
  let compileCalls=0;
  const meta='//META {"vb":[[1,0]],"vt":[],"vs":[],"vss":[],"fb":[],"ft":[],"fs":[],"fss":[],"fc":[],"attrs":[[0,"f",3],[1,"f",3]],"colors":[[0,"f",4],[1,"f",4]],"boff":1,"depth":false,"discard":false}\n';
  const body='@vertex fn vs()->@builtin(position) vec4f{return vec4f(0);}\n@fragment fn fs()->@location(0) vec4f{return vec4f(1);}\n';
  const outBytes=new TextEncoder().encode(meta+body);
  const api={
    memory:mem,
    reserve:()=>1024,
    compile_generic_render:()=>{
      compileCalls++;
      new Uint8Array(mem.buffer,4096,outBytes.length).set(outBytes);
      return outBytes.length;
    },
    result:()=>4096,
  };
  const diskStore=new Map();
  setShaderCache(api,{hashBytes:b=>'h'+b.length+':'+b[0],get:k=>diskStore.get(k),put:(k,v)=>diskStore.set(k,v)});
  let lastDesc=null;
  const gpu={
    features:new Set(),
    limits:{minStorageBufferOffsetAlignment:256},
    pushErrorScope(){},
    popErrorScope:async()=>null,
    createShaderModule:d=>d,
    createRenderPipelineAsync:async d=>{lastDesc=d;return {getBindGroupLayout:()=>({})};},
    createSampler:d=>d,
  };
  const objects=new Map();
  const lib={kind:'library',size:16,next:16,bytes:new Uint8Array(16).fill(3)};
  objects.set(1,lib);
  const cmd={gpu,compiler:api,objects,log:()=>{}};
  const desc=new Uint8Array(768),v=new DataView(desc.buffer);
  const w32=(p,a)=>a.forEach((x,i)=>v.setUint32(p+i*4,x,true));
  v.setBigUint64(24,1n,true);v.setBigUint64(32,1n,true);
  w32(40,[496,7,528,7]);
  desc.set(new TextEncoder().encode('mesh_vs'),496);
  desc.set(new TextEncoder().encode('mesh_fs'),528);
  w32(80,[560,2,608,2]);
  w32(560,[0,12,1,1, 1,12,2,1]); // slot 0 vertex, slot 1 instance
  w32(608,[0,30,0,0, 1,30,0,1]); // float32x3 per-vertex & per-instance
  w32(96,[1,2,252,0,4]);
  w32(128,[70,0,1,0,0,1,0,0,15]);
  w32(168,[115,0,1,0,0,1,0,0,15]);
  await pipeline(cmd,10,desc,1);
  assert.equal(compileCalls,1);
  const pipe=objects.get(10);
  assert.equal(pipe.generic,true);
  assert.deepEqual(pipe.targetSlots,[0,1]);
  assert.equal(lastDesc.vertex.buffers[1].stepMode,'instance');
  assert.equal(lastDesc.fragment.targets.length,2);
  // Fresh library object with same bytes hits OPFS shader cache (0 new Wasm calls)
  objects.set(1,{kind:'library',size:16,next:16,bytes:new Uint8Array(16).fill(3)});
  await pipeline(cmd,11,desc,2);
  assert.equal(compileCalls,1,'generic render shader hit OPFS disk cache');
  // Comparison sampler (compareFunction = 1 -> less)
  const sdv=new DataView(new ArrayBuffer(80));
  [1,1,0,1,1,2,0,1,1].forEach((x,i)=>sdv.setUint32(24+i*4,x,true));
  sdv.setUint32(68,1,true);
  sampler(cmd,20,sdv,3);
  assert.equal(objects.get(20).descriptor.compare,'less');
  assert.equal(objects.get(20).descriptor.addressModeW,'repeat');
});

test('Tabphone v13 fastGpuSubmit skips per-submission error scopes and batches deferred transient recycling',async()=>{
  const {MetalCommands}=await import('./metal-commands.mjs');
  const savedUsage=globalThis.GPUBufferUsage;
  globalThis.GPUBufferUsage={UNIFORM:64,COPY_DST:8,STORAGE:128,MAP_READ:1};
  try{
  let pushes=0,pops=0,workDoneCalls=0,submits=0;
  let resolveDone;
  const gpu={
    pushErrorScope(){pushes++;},
    popErrorScope(){pops++;return Promise.resolve(null);},
    createCommandEncoder:()=>({finish:()=>({})}),
    createBuffer:({size})=>({size,destroy(){this.destroyed=true;}}),
    queue:{
      submit(){submits++;},
      onSubmittedWorkDone(){
        workDoneCalls++;
        return new Promise(r=>{resolveDone=r;});
      },
    },
  };
  const device={gpuResident:true,fastGpuSubmit:true,clients:new Map()};
  const cmd=new MetalCommands(gpu,{device},()=>{},null);
  // 1. Batched deferred transient recycling: 4 micro-passes share 1 onSubmittedWorkDone fence!
  const bufs=[cmd.takeUniform(256),cmd.takeUniform(256),cmd.takeUniform(256),cmd.takeUniform(256)];
  cmd.queueDeferredTransients([bufs[0]]);
  cmd.queueDeferredTransients([bufs[1]]);
  cmd.queueDeferredTransients([bufs[2]]);
  cmd.queueDeferredTransients([bufs[3]]);
  assert.equal(workDoneCalls,0,'deferred transients wait for frame flush instead of creating per-pass fences');
  cmd.flushDeferredTransients();
  assert.equal(workDoneCalls,1,'single GPU fence created for entire frame batch');
  resolveDone();
  await new Promise(r=>setTimeout(r,0));
  assert.equal(cmd._uCount,4,'all 4 pooled uniforms recycled safely after single fence');
  // 2. fastGpuSubmit skips pushErrorScope/popErrorScope on pipelined execute()
  const empty=new Uint8Array(0);
  await cmd.execute(empty);
  assert.equal(submits,1);
  assert.equal(pushes,0,'fastGpuSubmit skips pushErrorScope IPC');
  assert.equal(pops,0,'fastGpuSubmit skips popErrorScope IPC');
  // 3. Default mode (fastGpuSubmit=false) retains full validation error scopes
  device.fastGpuSubmit=false;
  await cmd.execute(empty);
  assert.equal(pushes,1);
  assert.equal(pops,1);
  cmd.disposeTransients();
  }finally{
    globalThis.GPUBufferUsage=savedUsage;
  }
});

test('Tabphone v13 fused 1-RT kPresent (op=11, nin=8) handles immediate, deferred poll, and unsupported surfaces',async()=>{
  const {VirtualMetal}=await import('./virtual-metal.mjs');
  const rec=new Uint8Array(48+1480);
  const rv=new DataView(rec.buffer);
  rv.setUint32(0,0x56444749,true);rv.setUint32(4,3,true);rv.setUint32(36,1480,true);
  const vm=new VirtualMetal({features:new Set()},rec,()=>{},null);
  vm.profile={};
  const presented=[];
  let allowPresent=true;
  vm.display={
    sequence:0,
    present(s){
      if(!allowPresent)return false;
      this.sequence++;
      presented.push(s);
      return true;
    },
  };
  const waitEv={kind:'event',shared:true,value:5n};
  const sigEv={kind:'event',shared:true,value:1n};
  vm.ports.set(10,waitEv);
  vm.ports.set(20,sigEv);
  const woke=[];
  const link={async wake(slot,bytes){woke.push({slot,bytes});}};
  const makeFusedReq=(surf,wn,wv,ms,sn,sv)=>{
    const b=new Uint8Array(176),dv=new DataView(b.buffer);
    dv.setUint32(0,0x4b4c4749,true);dv.setUint32(4,11,true);dv.setUint32(28,8,true);
    dv.setBigUint64(48,BigInt(surf),true);
    dv.setBigUint64(72,BigInt(wn),true);dv.setBigUint64(80,BigInt(wv),true);
    dv.setBigUint64(88,BigInt(ms),true);
    dv.setBigUint64(96,BigInt(sn),true);dv.setBigUint64(104,BigInt(sv),true);
    return b;
  };
  // 1. Immediate ready wait -> presents and signals in 1 round-trip (status=0, out[0]=3)
  const r1=await vm.packet(link,3,makeFusedReq(77,10,5,1000,20,2));
  const v1=new DataView(r1.bytes.buffer);
  assert.equal(v1.getUint32(0,true),0);
  assert.equal(Number(v1.getBigUint64(48,true)),3,'copied(1) | signaled(2)');
  assert.deepEqual(presented,[77]);
  assert.equal(sigEv.value,2n);
  assert.equal(vm.profile.fusedPresents,1);
  // 2. Deferred wait -> returns null, then poll() presents + signals + wakes slot once waitEv advances!
  const r2=await vm.packet(link,4,makeFusedReq(88,10,6,1000,20,3));
  assert.equal(r2,null,'parks in displayWaits until waitEv reaches 6');
  assert.equal(vm.displayWaits.size,1);
  waitEv.value=6n;
  await vm.poll(link);
  assert.equal(vm.displayWaits.size,0);
  assert.deepEqual(presented,[77,88]);
  assert.equal(sigEv.value,3n);
  assert.equal(woke.length,1);
  assert.equal(woke[0].slot,4);
  const v2=new DataView(woke[0].bytes.buffer);
  assert.equal(v2.getUint32(0,true),0);
  assert.equal(Number(v2.getBigUint64(48,true)),3);
  // 3. Unsupported surface -> returns kIOReturnUnsupported without signaling sigEv
  allowPresent=false;
  const r3=await vm.packet(link,5,makeFusedReq(99,10,6,1000,20,4));
  const v3=new DataView(r3.bytes.buffer);
  assert.equal(v3.getUint32(0,true),0xe00002c7);
  assert.equal(Number(v3.getBigUint64(48,true)),0,'wait succeeded, not copied, not signaled');
  assert.equal(sigEv.value,3n,'sigEv left untouched on unsupported fallback');
  // 4. Legacy nin=3 kPresent stays 100% compatible
  allowPresent=true;
  const leg=new Uint8Array(176),ldv=new DataView(leg.buffer);
  ldv.setUint32(0,0x4b4c4749,true);ldv.setUint32(4,11,true);ldv.setUint32(28,3,true);
  ldv.setBigUint64(48,101n,true);
  const r4=await vm.packet(link,6,leg);
  assert.equal(new DataView(r4.bytes.buffer).getUint32(0,true),0);
  assert.equal(Number(new DataView(r4.bytes.buffer).getBigUint64(48,true)),1);
  // 5. Record reserved bit 0 advertises piggyback batch support
  assert.equal(new DataView(vm.record.buffer).getUint32(44,true)&1,1);
});

test('Tabphone v13 piggyback sel=5 batch on sel=0 executes lifecycle ops before draining queue',async()=>{
  const {VirtualMetal}=await import('./virtual-metal.mjs');
  const rec=new Uint8Array(48+1480);
  const rv=new DataView(rec.buffer);
  rv.setUint32(0,0x56444749,true);rv.setUint32(4,3,true);rv.setUint32(36,1480,true);
  const vm=new VirtualMetal({features:new Set()},rec,()=>{},null);
  vm.submitBatch=true;
  vm.profile={};
  const openReq=new Uint8Array(176),odv=new DataView(openReq.buffer);
  odv.setUint32(0,0x4b4c4749,true);odv.setUint32(4,2,true);
  const openRep=await vm.packet({},1,openReq);
  const cid=Number(new DataView(openRep.bytes.buffer).getBigUint64(16,true));
  const client=vm.clients.get(cid);
  client.open=true;
  const order=[];
  client.commands.control=async(msg,seq)=>{order.push(['control',new DataView(msg.buffer,msg.byteOffset,msg.byteLength).getUint32(0,true),seq]);};
  client.drain=async(q)=>{order.push(['drain',q.submit]);};
  client.queues.set(cid*2**40+1,{id:cid*2**40+1,submit:4<<20,complete:(4<<20)+65536,inSize:4096,outSize:4096,pending:[]});
  // Build a piggybacked sel=5 destroy (type 513, size 24) inside a sel=0 packet!
  const body=new Uint8Array(24),bdv=new DataView(body.buffer);
  bdv.setUint32(0,513,true);bdv.setUint32(4,24,true);bdv.setBigUint64(16,(BigInt(cid)<<40n)+9n,true);
  const subReq=new Uint8Array(176+24),sdv=new DataView(subReq.buffer);
  sdv.setUint32(0,0x4b4c4749,true);sdv.setUint32(4,4,true);sdv.setUint32(24,0,true);
  sdv.setUint32(28,1,true);sdv.setUint32(36,24,true);sdv.setBigUint64(48,BigInt(4<<20),true);
  subReq.set(body,176);
  const subRep=await vm.packet({},1,subReq);
  assert.equal(new DataView(subRep.bytes.buffer).getUint32(0,true),0);
  assert.deepEqual(order,[['control',513,1],['drain',4<<20]]);
  assert.equal(vm.profile.piggybackBatches,1);
  assert.equal(vm.profile.batchedOps,1);

  // Also test piggybacked sel=5 batch on sel=0x105 (control) via reserved bit 1
  assert.equal(new DataView(vm.record.buffer).getUint32(44,true)&3,3);
  const ctrlMsg=new Uint8Array(24),cdv=new DataView(ctrlMsg.buffer);
  cdv.setUint32(0,516,true);cdv.setUint32(4,24,true);cdv.setBigUint64(16,(BigInt(cid)<<40n)+10n,true);
  const ctrlReq=new Uint8Array(176+48),qdv=new DataView(ctrlReq.buffer);
  qdv.setUint32(0,0x4b4c4749,true);qdv.setUint32(4,4,true);qdv.setUint32(24,0x105,true);
  qdv.setUint32(28,1,true);qdv.setUint32(32,1,true);qdv.setUint32(36,48,true);
  qdv.setBigUint64(48,24n,true);
  ctrlReq.set(body,176);
  ctrlReq.set(ctrlMsg,176+24);
  const ctrlRep=await vm.packet({},1,ctrlReq);
  assert.equal(new DataView(ctrlRep.bytes.buffer).getUint32(0,true),0);
  assert.equal(Number(new DataView(ctrlRep.bytes.buffer).getBigUint64(48,true)),3,'control seq advances after batch');
  assert.deepEqual(order,[['control',513,1],['drain',4<<20],['control',513,2],['control',516,3]]);
  assert.equal(vm.profile.piggybackBatches,2);
});

test('Tabphone v14 Direct-RAM atomic wakes slot (reserved bit 2) updates q.complete+128 monotonically',async()=>{
  const {VirtualMetal}=await import('./virtual-metal.mjs');
  const {MetalLink}=await import('./guest-metal.mjs');
  const rec=new Uint8Array(48+1480);
  const rv=new DataView(rec.buffer);
  rv.setUint32(0,0x56444749,true);rv.setUint32(4,3,true);rv.setUint32(36,1480,true);
  const vm=new VirtualMetal({features:new Set()},rec,()=>{},null);
  assert.equal(new DataView(vm.record.buffer).getUint32(44,true)&7,7,'advertises bits 0,1,2');

  const ram=new SharedArrayBuffer(64*4096);
  const evictGen=new Int32Array(new SharedArrayBuffer(4));
  Atomics.store(evictGen,0,1);
  const link=new MetalLink(vm,()=>{});
  link.enableDirectRam(true);
  link.attachDirectRam(ram,evictGen);
  link.directVerified=true;
  const pfnTable=link._pfnTable(1);
  pfnTable[1]=5; // region offset 4096 -> physical frame 5 (byte offset 20480)

  assert.equal(link.writeDirectU64Atomic(1,4096+128,42n),true);
  const ram64=new BigInt64Array(ram);
  assert.equal(Atomics.load(ram64,(5*4096+128)>>>3),42n);
  assert.equal(link.directStats.wakesDirectHits,1);

  // Unaligned or uncached page returns false safely without touching RAM
  assert.equal(link.writeDirectU64Atomic(1,4096+129,99n),false);
  assert.equal(link.writeDirectU64Atomic(1,8192+128,99n),false);

  // Eviction invalidates PFN table and returns false safely
  Atomics.store(evictGen,0,2);
  assert.equal(link.writeDirectU64Atomic(1,4096+128,43n),false);
  assert.equal(link.directStats.evictions,1);
});

test('Tabphone v15 reserved bit 3 enables op=517/539 sel=5 piggyback batching with ownership validation',async()=>{
  const {VirtualMetal}=await import('./virtual-metal.mjs');
  const rec=new Uint8Array(48+1480);
  const rv=new DataView(rec.buffer);
  rv.setUint32(0,0x56444749,true);rv.setUint32(4,3,true);rv.setUint32(36,1480,true);
  const vm=new VirtualMetal({features:new Set()},rec,()=>{},null);
  vm.submitBatch=true;
  vm.profile={};
  assert.equal(new DataView(vm.record.buffer).getUint32(44,true)&15,15,'advertises bits 0,1,2,3');

  const openReq=new Uint8Array(176),odv=new DataView(openReq.buffer);
  odv.setUint32(0,0x4b4c4749,true);odv.setUint32(4,2,true);
  const openRep=await vm.packet({},1,openReq);
  const cid=Number(new DataView(openRep.bytes.buffer).getBigUint64(16,true));
  const client=vm.clients.get(cid);
  client.open=true;
  const order=[];
  client.commands.control=async(msg,seq)=>{order.push([new DataView(msg.buffer,msg.byteOffset,msg.byteLength).getUint32(0,true),seq]);};

  // Valid batch: op=517 (48 B) + op=539 (112 B) owned by cid
  const batch=new Uint8Array(48+112),bdv=new DataView(batch.buffer);
  bdv.setUint32(0,517,true);bdv.setUint32(4,48,true);bdv.setBigUint64(16,(BigInt(cid)<<40n)+1n,true);
  bdv.setUint32(48,539,true);bdv.setUint32(52,112,true);
  bdv.setBigUint64(48+16,(BigInt(cid)<<40n)+2n,true);
  bdv.setBigUint64(48+32,(BigInt(cid)<<40n)+1n,true);

  const req=new Uint8Array(176+batch.length),qdv=new DataView(req.buffer);
  qdv.setUint32(0,0x4b4c4749,true);qdv.setUint32(4,4,true);qdv.setUint32(24,5,true);
  qdv.setUint32(32,1,true);qdv.setUint32(36,batch.length,true);
  req.set(batch,176);
  const rep=await vm.packet({},1,req);
  assert.equal(new DataView(rep.bytes.buffer).getUint32(0,true),0);
  assert.equal(Number(new DataView(rep.bytes.buffer).getBigUint64(48,true)),2);
  assert.deepEqual(order,[[517,1],[539,2]]);

  // Spoofed buffer owner on op=539 MUST be rejected before executing anything!
  const bad=batch.slice(),badv=new DataView(bad.buffer);
  badv.setBigUint64(48+32,(BigInt(cid+1)<<40n)+1n,true);
  const badReq=new Uint8Array(176+bad.length),badQ=new DataView(badReq.buffer);
  badQ.setUint32(0,0x4b4c4749,true);badQ.setUint32(4,4,true);badQ.setUint32(24,5,true);
  badQ.setUint32(32,1,true);badQ.setUint32(36,bad.length,true);
  badReq.set(bad,176);
  const badRep=await vm.packet({},1,badReq);
  assert.equal(new DataView(badRep.bytes.buffer).getUint32(0,true),0xe00002c2);
  assert.equal(order.length,2,'rejected batch executed zero ops');
});

test('Tabphone v15 Direct-RAM close() preserves live client PFNs across +1 evictGen and zero() handles up to 4 MiB in-place',async()=>{
  const {MetalLink}=await import('./guest-metal.mjs');
  // 256 pages = 1 MiB SAB (enough to verify >512 KiB in-place zero + close absorption)
  const ram=new SharedArrayBuffer(256*4096);
  const ramBytes=new Uint8Array(ram);
  const evict=new Int32Array(new SharedArrayBuffer(4));
  Atomics.store(evict,0,10);
  const link=new MetalLink({profile:null},()=>{});
  link.enableDirectRam(true);
  link.attachDirectRam(ram,evict);
  link.directVerified=true;
  const t1=link._pfnTable(1),t2=link._pfnTable(2);
  // Populate 200 pages (800 KiB > old 512 KiB limit) for client 1 and 1 page for client 2
  for(let i=0;i<200;i++){
    t1[i]=10+i;
    ramBytes[(10+i)*4096]=0xab;
  }
  t2[0]=220;
  let posts=[];
  link.post=async(code,data,id)=>{
    posts.push({code,data,id});
    if(code===6)Atomics.add(evict,0,1); // closing client memfd calls shmem_undo_range once
    return new Uint8Array(0);
  };
  // 1. 800 KiB zero() scrubs in-place with 0 op=8 mailbox calls and 0 evictions!
  await link.zero(1,0,200*4096);
  assert.equal(posts.length,0,'800 KiB cached zero() scrubbed in-place without op=8');
  assert.equal(link.directStats.zeroDirectHits,1);
  assert.equal(ramBytes[10*4096],0);
  assert.equal(ramBytes[(10+199)*4096],0);
  // 1b. Multi-chunk uncached zero() (8 MiB = 2 chunks) absorbs each chunk's +1 evictGen
  //     and keeps live client 2 PFN table intact even if writeDirectU64Atomic interleaves!
  let midChunkWakeResult=null;
  link.post=async(code,data,id)=>{
    posts.push({code,data,id});
    if(code===8){
      Atomics.add(evict,0,1);
      midChunkWakeResult=link.writeDirectU64Atomic(2,128,99n);
    }
    if(code===6)Atomics.add(evict,0,1);
    return new Uint8Array(0);
  };
  await link.zero(1,4096*200,8*1024*1024);
  assert.equal(midChunkWakeResult,false,'interleaved wake skips during own multi-chunk zero without wiping PFN cache');
  assert.equal(link.directStats.evictions,0,'2-chunk op=8 zero() produces 0 global evictions');
  assert.equal(link.pfnTables.get(2)[0],220,'live client 2 PFN still intact after 8 MiB zero()');
  // 2. close(1) triggers +1 evictGen -> absorbed cleanly, preserving client 2 PFN table!
  await link.close(1);
  assert.equal(link.pfnTables.has(1),false);
  assert.equal(link.pfnTables.get(2)[0],220,'live client 2 PFN preserved');
  assert.equal(link._checkEvict(),13);
  assert.equal(link.directStats.evictions,0,'close(1) +1 evictGen absorbed with 0 global evictions');
  assert.equal(link.pfnTables.get(2)[0],220,'live client 2 PFN still intact after _checkEvict');
  // 3. Concurrent external eviction during close() (+2 delta) MUST invalidate remaining tables!
  const t3=link._pfnTable(3);
  t3[0]=225;
  link.post=async(code)=>{
    if(code===6)Atomics.add(evict,0,2); // own close (+1) + concurrent external eviction (+1)
    return new Uint8Array(0);
  };
  await link.close(3);
  assert.equal(link._checkEvict(),15);
  assert.equal(link.directStats.evictions,1,'+2 evictGen triggers full cache clear');
  assert.equal(link.pfnTables.size,0);
});

test('Tabphone v15 gpuView, defaultTextureView, and pipelineLayout0 cache WeakMap views safely across shallow copies',async()=>{
  const {gpuView,defaultTextureView,pipelineLayout0,clearTextureViews}=await import('./metal-view.mjs');
  let viewCreates=0,defCreates=0,layoutCalls=0;
  const handle={
    createView(opts){
      if(opts){viewCreates++;return {kind:'sub',opts};}
      defCreates++;return {kind:'def'};
    },
  };
  const tex={format:'bgra8unorm',mips:2,slices:1,baseMip:0,baseSlice:0,volume:false,type:2,handle};
  const v1=gpuView(tex);
  const v2=gpuView(tex);
  assert.equal(v1,v2,'identical gpuView returns cached GPUTextureView');
  assert.equal(viewCreates,1);
  // Shallow copy with different mip level (like attachmentLevel) gets its own distinct cached view!
  const mip1={...tex,baseMip:1,mips:1};
  const v3=gpuView(mip1);
  const v4=gpuView(mip1);
  assert.notEqual(v3,v1);
  assert.equal(v3,v4);
  assert.equal(viewCreates,2);
  // defaultTextureView caches snapshot.createView() and clears cleanly on destroy
  const d1=defaultTextureView(handle);
  const d2=defaultTextureView(handle);
  assert.equal(d1,d2);
  assert.equal(defCreates,1);
  clearTextureViews(handle);
  const v5=gpuView(tex);
  assert.notEqual(v5,v1,'clearTextureViews evicts cached views');
  assert.equal(viewCreates,3);
  // pipelineLayout0 caches getBindGroupLayout(0)
  const pipe={getBindGroupLayout(i){layoutCalls++;return {i};}};
  assert.equal(pipelineLayout0(pipe),pipelineLayout0(pipe));
  assert.equal(layoutCalls,1);
});

test('Tabphone v15 Render packs multiple draw uniforms into one aligned 64 KiB slab buffer',async()=>{
  const {Render}=await import('./metal-render.mjs');
  const savedUsage=globalThis.GPUBufferUsage;
  globalThis.GPUBufferUsage={UNIFORM:64,COPY_DST:8};
  try{
    let slabCreates=0;
    const copies=[],bindGroups=[];
    const gpu={
      limits:{minUniformBufferOffsetAlignment:256},
      createBuffer:({size})=>{slabCreates++;return {id:'slab'+slabCreates,size};},
      createBindGroup:d=>{bindGroups.push(d);return d;},
    };
    const encoder={copyBufferToBuffer:(s,so,d,doff,n)=>copies.push({d:d.id,doff,n})};
    const tex={kind:'texture',width:16,height:16,depth:1,mips:1,slices:1,samples:1,format:'bgra8unorm',
      handle:{createView:()=>'v'}};
    const objects=new Map([[1,tex],[2,{kind:'buffer',size:4096}],[3,{kind:'buffer',size:4096}]]);
    const cmd={gpu,objects,takeUniform:size=>{slabCreates++;return {id:'slab'+slabCreates,size};}};
    const desc=new Uint8Array(152+88),dv=new DataView(desc.buffer);
    dv.setUint32(0,1,true);dv.setUint32(20,1,true);
    dv.setBigUint64(152,1n,true);dv.setUint32(152+48,2,true);dv.setUint32(152+52,1,true);
    const scratch=[];
    const r=new Render(dv,cmd,id=>'buf'+id,encoder,scratch,()=>{},()=>{});
    r.pipeline={kind:'pipeline',format:'bgra8unorm',depthFormat:null,samples:1,fixed:true,bindings:[0],buffers:[{arrayStride:16}],
      pipeline:{getBindGroupLayout:()=>'L0'},descriptor:{},variants:new Map()};
    r.vertex.set(0,[2,0]);r.vertex.set(2,[3,0]);
    r.draw(0,4,1,0);
    r.draw(0,4,1,0);
    r.draw(0,4,1,0);
    assert.equal(slabCreates,1,'3 draws share 1 pooled 64 KiB uniform slab');
    assert.equal(scratch.length,1);
    assert.deepEqual(bindGroups.map(b=>b.entries[0].resource),
      [{buffer:scratch[0],offset:0,size:464},
       {buffer:scratch[0],offset:512,size:464},
       {buffer:scratch[0],offset:1024,size:464}]);
    assert.deepEqual(copies.map(c=>c.doff),[368,512+368,1024+368]);
  }finally{
    globalThis.GPUBufferUsage=savedUsage;
  }
});

test('Tabphone v16 dynamic uniform offset GPUBindGroup cache reuses bind groups across offsets and pipelines',async()=>{
  const {dynamicPipelineLayout,cachedDynamicBindGroup}=await import('./metal-view.mjs');
  const {Render}=await import('./metal-render.mjs');
  const savedUsage=globalThis.GPUBufferUsage;
  globalThis.GPUBufferUsage={UNIFORM:64,COPY_DST:8};
  try{
    let bglCreates=0,plCreates=0,bgCreates=0;
    const setBgCalls=[];
    const gpu={
      limits:{minUniformBufferOffsetAlignment:256},
      createBindGroupLayout:desc=>{bglCreates++;return {id:'bgl'+bglCreates,desc};},
      createPipelineLayout:desc=>{plCreates++;return {id:'pl'+plCreates,desc};},
      createBuffer:({size})=>({id:'slab',size}),
      createBindGroup:desc=>{bgCreates++;return {id:'bg'+bgCreates,desc};},
    };
    const dyn0=dynamicPipelineLayout(gpu,'fixed:0');
    assert.equal(dyn0,dynamicPipelineLayout(gpu,'fixed:0'),'layout cache reuses identical spec');
    assert.equal(bglCreates,1);assert.equal(plCreates,1);
    assert.equal(dyn0.bgl.desc.entries[0].buffer.hasDynamicOffset,true);

    const dynTex=dynamicPipelineLayout(gpu,'fixed:1');
    assert.notEqual(dynTex,dyn0);
    assert.equal(dynTex.bgl.desc.entries.length,3);

    const encoder={
      copyBufferToBuffer(){},
      beginRenderPass:()=>({
        setPipeline(){},
        setBindGroup:(idx,bg,dyn)=>setBgCalls.push({idx,bg:bg.id,dyn}),
        setVertexBuffer(){},
        draw(){},
        end(){},
      }),
    };
    const profile={};
    const tex={kind:'texture',width:16,height:16,depth:1,mips:1,slices:1,samples:1,format:'bgra8unorm',
      handle:{createView:()=>({id:'dstView'})}};
    const srcA={kind:'texture',width:16,height:16,depth:1,mips:1,slices:1,samples:1,format:'bgra8unorm',
      handle:{createView:()=>({id:'srcA'})}};
    const srcB={kind:'texture',width:16,height:16,depth:1,mips:1,slices:1,samples:1,format:'bgra8unorm',
      handle:{createView:()=>({id:'srcB'})}};
    const samp={kind:'sampler',normalized:true,state:{id:'samp0'}};
    const objects=new Map([[1,tex],[2,{kind:'buffer',size:4096}],[3,{kind:'buffer',size:4096}],[4,srcA],[5,srcB]]);
    const sharedSlab={id:'slab',size:65536};
    const cmd={gpu,objects,memory:{device:{profile}},takeUniform:()=>sharedSlab};
    const desc=new Uint8Array(152+88),dv=new DataView(desc.buffer);
    dv.setUint32(0,1,true);dv.setUint32(20,1,true);
    dv.setBigUint64(152,1n,true);dv.setUint32(152+48,2,true);dv.setUint32(152+52,1,true);
    const scratch=[];
    const r=new Render(dv,cmd,id=>'buf'+id,encoder,scratch,()=>{},()=>{});
    // Two distinct solid-color pipelines sharing dyn0 should reuse 1 single GPUBindGroup!
    const pipeA={kind:'pipeline',format:'bgra8unorm',depthFormat:null,samples:1,fixed:true,bindings:[0],
      buffers:[{arrayStride:16}],pipeline:{id:'pA'},descriptor:{},variants:new Map(),dynLayout:dyn0};
    const pipeB={...pipeA,pipeline:{id:'pB'}};
    const pipeTex={kind:'pipeline',format:'bgra8unorm',depthFormat:null,samples:1,fixed:true,sampled:true,bindings:[0],
      buffers:[{arrayStride:16}],pipeline:{id:'pT'},descriptor:{},variants:new Map(),dynLayout:dynTex};
    r.vertex.set(0,[2,0]);r.vertex.set(2,[3,0]);
    r.pipeline=pipeA;r.draw(0,4,1,0);
    r.pipeline=pipeB;r.draw(0,4,1,0);
    r.pipeline=pipeTex;r.samplers.set(0,samp);r.textures.set(3,srcA);r.draw(0,4,1,0);
    r.draw(0,4,1,0);
    r.textures.set(3,srcB);r.draw(0,4,1,0);
    r.end();
    assert.equal(bgCreates,3,'5 draws across 3 pipelines produce only 3 GPUBindGroups (2 cache hits)');
    assert.equal(profile.bindGroupCacheHits,2);
    assert.equal(profile.bindGroupCacheMisses,3);
    assert.deepEqual(setBgCalls,[
      {idx:0,bg:'bg1',dyn:[0]},
      {idx:0,bg:'bg1',dyn:[512]},
      {idx:0,bg:'bg2',dyn:[1024]},
      {idx:0,bg:'bg2',dyn:[1536]},
      {idx:0,bg:'bg3',dyn:[2048]},
    ]);
    // Direct helper check for gamma storage buffer wrapper unwrapping
    const gBuf={id:'gamma0'};
    const g1=cachedDynamicBindGroup(gpu,dyn0.bgl,sharedSlab,464,[{binding:0},{binding:9,resource:{buffer:gBuf}}]);
    const g2=cachedDynamicBindGroup(gpu,dyn0.bgl,sharedSlab,464,[{binding:0},{binding:9,resource:{buffer:gBuf}}]);
    assert.equal(g1,g2,'storage buffer wrapper unwraps cleanly to same cached bind group');
  }finally{
    globalThis.GPUBufferUsage=savedUsage;
  }
});

test('Tabphone v16 4 KiB shadow dirty-chunk writeBuffer and unchanged linear-texture sync skip',async()=>{
  const savedBuf=globalThis.GPUBufferUsage,savedTex=globalThis.GPUTextureUsage,savedMap=globalThis.GPUMapMode;
  globalThis.GPUBufferUsage={COPY_SRC:4,COPY_DST:8,VERTEX:32,INDEX:16,UNIFORM:64,STORAGE:128,INDIRECT:256,MAP_READ:1};
  globalThis.GPUTextureUsage={COPY_SRC:1,COPY_DST:2,TEXTURE_BINDING:4,RENDER_ATTACHMENT:16,STORAGE_BINDING:8};
  globalThis.GPUMapMode={READ:1,WRITE:2};
  try{
    const writes=[],copies=[];
    const profile={};
    const gpu={
      features:new Set(),
      limits:{maxStorageBufferBindingSize:64<<20,maxTextureDimension3D:2048,maxTextureArrayLayers:256},
      createBuffer:({size,usage})=>({
        size,usage,
        mapAsync:()=>Promise.resolve(),
        getMappedRange:()=>new ArrayBuffer(size),
        unmap(){},
        destroy(){},
      }),
      createTexture:({size})=>({size,createView:()=>({}),destroy(){}}),
      createCommandEncoder:()=>({
        copyBufferToBuffer:(s,so,d,doff,n)=>copies.push({op:'b2b',so,doff,n}),
        copyBufferToTexture:(s,d,e)=>copies.push({op:'b2t',offset:s.offset,e}),
        copyTextureToBuffer:(s,d,e)=>copies.push({op:'t2b',offset:d.offset,e}),
        copyTextureToTexture:(s,d,e)=>copies.push({op:'t2t',e}),
        clearBuffer(){},
        finish:()=>({}),
      }),
      pushErrorScope(){},popErrorScope:()=>Promise.resolve(null),
      queue:{
        writeBuffer:(buf,off,data)=>writes.push({buf,off,len:data.byteLength,first:data[0]}),
        submit(){},
        onSubmittedWorkDone:()=>Promise.resolve(),
      },
    };
    const ram=new Uint8Array(65536);
    for(let i=0;i<ram.length;i++)ram[i]=(i*7+13)&255;
    const guestAt=4<<20;
    const sab=new SharedArrayBuffer(128*1024);
    const sabBytes=new Uint8Array(sab);
    sabBytes.set(ram,4096); // map guest pages 0..15 -> PFNs 1..16
    const evict=new Int32Array(new SharedArrayBuffer(4));
    const link=new MetalLink({profile},()=>{});
    link.enableDirectRam(true);
    link.attachDirectRam(sabBytes,evict);
    link.directVerified=true;
    const pfnTbl=link._pfnTable(1);
    for(let p=0;p<16;p++)pfnTbl[(guestAt>>>12)+p]=1+p;

    const memory={
      id:1,device:{profile},link,
      validate(){},
      read:(at,n)=>Promise.resolve(sabBytes.slice(4096+(at-guestAt),4096+(at-guestAt)+n)),
      write:(at,data)=>{sabBytes.set(data,4096+(at-guestAt));return Promise.resolve();},
    };
    const cmd=new MetalCommands(gpu,memory,()=>{});
    const bufA=2**40+1,bufB=2**40+2,texId=2**40+3;
    // Create two 64 KiB shared buffers (op 517)
    const mkBuf=(id,at,size)=>{
      const b=new Uint8Array(48),dv=view(b);
      set(dv,0,517);set(dv,4,48);word(dv,16,id);word(dv,32,at);word(dv,40,size);
      return b;
    };
    await cmd.control(mkBuf(bufA,guestAt,65536));
    await cmd.control(mkBuf(bufB,guestAt,65536));
    // 1. First read of bufA (64 KiB): uploads all 64 KiB
    const copyOp=(src,dst,so,doff,n)=>Uint8Array.from([...op(3),...op(12288,src,dst,so,doff,n),...op(4)]);
    // Use copyBufferToBuffer into a private buffer so bufA stays read-only
    const privId=2**40+4;
    const mkPriv=(id,size)=>{
      const b=new Uint8Array(40),dv=view(b);
      set(dv,0,516);set(dv,4,40);word(dv,16,id);word(dv,32,size);
      return b;
    };
    await cmd.control(mkPriv(privId,65536));
    await cmd.execute(copyOp(bufA,privId,0,0,65536));
    assert.equal(writes.length,1);
    assert.equal(writes[0].off,0);assert.equal(writes[0].len,65536);
    assert.equal(profile.shadowDirtyBytes,65536);
    assert.equal(profile.shadowSkippedBytes,0);

    // 2. Second read with identical RAM: 0 writeBuffer calls!
    writes.length=0;
    await cmd.execute(copyOp(bufA,privId,0,0,65536));
    assert.equal(writes.length,0,'unchanged 64 KiB buffer emits 0 writeBuffer calls');
    assert.equal(profile.shadowSkippedBytes,65536);

    // 3. Mutate 1 byte in page 5 (offset 5*4096 + 17): only 4 KiB uploaded!
    sabBytes[4096+5*4096+17]^=0xff;
    writes.length=0;
    await cmd.execute(copyOp(bufA,privId,0,0,65536));
    assert.equal(writes.length,1);
    assert.equal(writes[0].off,5*4096);assert.equal(writes[0].len,4096);
    assert.equal(profile.shadowDirtyBytes,65536+4096);

    // 4. GPU write into bufA invalidates shadow range, forcing next read to re-upload that range
    writes.length=0;
    await cmd.execute(copyOp(privId,bufA,0,0,8192));
    // Now read bufA[0..65536]: pages 0..1 were GPU-written so they must re-upload (8 KiB) while pages 2..15 skip (56 KiB)!
    writes.length=0;
    await cmd.execute(copyOp(bufA,privId,0,0,65536));
    assert.equal(writes.length,1);
    assert.equal(writes[0].off,0);assert.equal(writes[0].len,8192);

    // 5. Linear texture sync skip when backing RAM matches shadow via tryCompareBufferShadow
    const mkLinTex=(id,bufId)=>{
      const b=new Uint8Array(112),dv=view(b);
      set(dv,0,539);set(dv,4,112);word(dv,16,id);word(dv,32,bufId);word(dv,40,0);word(dv,48,256);word(dv,56,65536);
      set(dv,64,80);set(dv,68,2);set(dv,72,64);set(dv,76,256);set(dv,80,1);set(dv,84,1);set(dv,88,1);set(dv,92,1);
      return b;
    };
    const dstTexId=2**40+5;
    const mkPrivTex=id=>{
      const b=new Uint8Array(104),dv=view(b);
      set(dv,0,519);set(dv,4,104);word(dv,16,id);
      set(dv,56,80);set(dv,60,2);set(dv,64,64);set(dv,68,256);set(dv,72,1);set(dv,76,1);set(dv,80,1);set(dv,84,1);
      return b;
    };
    await cmd.control(mkLinTex(texId,bufA));
    await cmd.control(mkPrivTex(dstTexId));
    const blitTex=Uint8Array.from([...op(3),...op(12293,texId,dstTexId,0,0,0,0,0,64,256,1,0,0,0,0,0),...op(4)]);
    // First blit: syncs linear texture via copyBufferToTexture
    copies.length=0;writes.length=0;
    await cmd.execute(blitTex);
    assert.ok(copies.some(c=>c.op==='b2t'),'first read syncs linear texture');
    assert.equal(profile.linearSyncSkipped||0,0);
    // Second blit with unchanged guest RAM: skips copyBufferToTexture AND upload!
    copies.length=0;writes.length=0;
    await cmd.execute(blitTex);
    assert.equal(copies.filter(c=>c.op==='b2t').length,0,'second unchanged blit skips linear sync');
    assert.equal(writes.length,0);
    assert.equal(profile.linearSyncSkipped,1);
    // Mutate 1 byte in guest RAM: immediately detects dirty and re-syncs!
    sabBytes[4096+12*4096+3]^=0x55;
    copies.length=0;writes.length=0;
    await cmd.execute(blitTex);
    assert.ok(copies.some(c=>c.op==='b2t'),'dirty guest RAM triggers fresh linear sync');
    assert.equal(writes.length,1);assert.equal(writes[0].off,12*4096);assert.equal(writes[0].len,4096);
    assert.equal(profile.linearSyncSkipped,1);
    cmd.close();
  }finally{
    globalThis.GPUBufferUsage=savedBuf;
    globalThis.GPUTextureUsage=savedTex;
    globalThis.GPUMapMode=savedMap;
  }
});

test('Tabphone v17 blur, brim, and material dynamicPipelineLayout & cachedDynamicBindGroup reuse',async()=>{
  const {dynamicPipelineLayout,cachedDynamicBindGroup}=await import('./metal-view.mjs');
  let bglCount=0,plCount=0,bgCount=0;
  const gpu={
    createBindGroupLayout:desc=>{bglCount++;return {kind:'bgl',entries:desc.entries};},
    createPipelineLayout:desc=>{plCount++;return {kind:'pl',bgls:desc.bindGroupLayouts};},
    createBindGroup:desc=>{bgCount++;return {kind:'bg',layout:desc.layout,entries:desc.entries};},
  };
  const expectedCounts=[
    ['blur',3],
    ['brim:111',2],
    ['brim:2',3],
    ['mat:115',2],
    ['mat:114',4],
    ['mat:117',7],
  ];
  for(const [spec,n] of expectedCounts){
    const l1=dynamicPipelineLayout(gpu,spec);
    const l2=dynamicPipelineLayout(gpu,spec);
    assert.equal(l1,l2,'layout cached per (gpu, spec) for '+spec);
    assert.equal(l1.bgl.entries.length,n,'binding count for '+spec);
    assert.equal(l1.bgl.entries[0].buffer.hasDynamicOffset,true,'binding 0 hasDynamicOffset for '+spec);
  }
  assert.equal(bglCount,expectedCounts.length);
  assert.equal(plCount,expectedCounts.length);
  // Verify bind-group reuse across dynamic uniform offsets on blur and mat:117
  const profile={};
  const slab={id:'slab0'};
  const tex1={id:'tex1'},tex2={id:'tex2'},tex5={id:'tex5'};
  const s3={id:'s3'},s4={id:'s4'},s6={id:'s6'};
  const blurLayout=dynamicPipelineLayout(gpu,'blur');
  const blurEntries=[{binding:0,resource:{buffer:slab,offset:0,size:464}},{binding:1,resource:tex1},{binding:2,resource:s3}];
  const b1=cachedDynamicBindGroup(gpu,blurLayout.bgl,slab,464,blurEntries,profile);
  const b2=cachedDynamicBindGroup(gpu,blurLayout.bgl,slab,464,blurEntries,profile);
  assert.equal(b1,b2,'identical blur resources reuse cached GPUBindGroup');
  const mat117=dynamicPipelineLayout(gpu,'mat:117');
  const mEntries=[
    {binding:0,resource:{buffer:slab,offset:0,size:464}},
    {binding:1,resource:tex1},{binding:2,resource:tex2},
    {binding:3,resource:s3},{binding:4,resource:s4},
    {binding:5,resource:tex5},{binding:6,resource:s6},
  ];
  const m1=cachedDynamicBindGroup(gpu,mat117.bgl,slab,464,mEntries,profile);
  const m2=cachedDynamicBindGroup(gpu,mat117.bgl,slab,464,mEntries,profile);
  assert.equal(m1,m2,'identical mat:117 7-binding resources reuse cached GPUBindGroup');
  assert.equal(profile.bindGroupCacheHits,2);
  assert.equal(profile.bindGroupCacheMisses,2);
  assert.equal(bgCount,2);
});

test('Tabphone v18 path dynamicPipelineLayout and cachedDynamicBindGroup reuse',async()=>{
  const {dynamicPipelineLayout,cachedDynamicBindGroup}=await import('./metal-view.mjs');
  let bgCount=0;
  const gpu={
    createBindGroupLayout:desc=>({kind:'bgl',entries:desc.entries}),
    createPipelineLayout:desc=>({kind:'pl',bgls:desc.bindGroupLayouts}),
    createBindGroup:desc=>{bgCount++;return {kind:'bg',layout:desc.layout,entries:desc.entries};},
  };
  const pathLayout=dynamicPipelineLayout(gpu,'path');
  assert.ok(pathLayout,'path dynamicPipelineLayout created');
  assert.equal(pathLayout.bgl.entries.length,1);
  assert.equal(pathLayout.bgl.entries[0].buffer.hasDynamicOffset,true);
  const slab={id:'slab-path'};
  const profile={};
  const p1=cachedDynamicBindGroup(gpu,pathLayout.bgl,slab,464,[{binding:0,resource:{buffer:slab,offset:0,size:464}}],profile);
  const p2=cachedDynamicBindGroup(gpu,pathLayout.bgl,slab,464,[{binding:0,resource:{buffer:slab,offset:0,size:464}}],profile);
  assert.equal(p1,p2,'path draws reuse single cached GPUBindGroup per slab');
  assert.equal(bgCount,1);
  assert.equal(profile.bindGroupCacheHits,1);
});

test('Tabphone v20 16 MiB uniform slab pool and pooled sampledView texture/view/bindgroup reuse',async()=>{
  const {sampledView,cachedDynamicBindGroup,dynamicPipelineLayout}=await import('./metal-view.mjs');
  const savedBuf=globalThis.GPUBufferUsage,savedTex=globalThis.GPUTextureUsage;
  globalThis.GPUBufferUsage={UNIFORM:64,COPY_DST:8,STORAGE:128};
  globalThis.GPUTextureUsage={RENDER_ATTACHMENT:16,TEXTURE_BINDING:4,COPY_DST:2};
  try{
    let bufs=0,texs=0,views=0,bgs=0,destroyed=0;
    const gpu={
      createBuffer:desc=>({id:++bufs,size:desc.size,destroy(){destroyed++;}}),
      createTexture:desc=>({id:++texs,size:desc.size,format:desc.format,
        createView:opts=>({id:++views,opts}),destroy(){destroyed++;}}),
      createShaderModule:()=>({}),
      createRenderPipeline:()=>({getBindGroupLayout:()=>({kind:'sample-bgl'})}),
      createBindGroupLayout:desc=>({kind:'bgl',entries:desc.entries}),
      createPipelineLayout:desc=>({kind:'pl',bgls:desc.bindGroupLayouts}),
      createBindGroup:desc=>({id:++bgs,layout:desc.layout,entries:desc.entries}),
      queue:{onSubmittedWorkDone:()=>Promise.resolve()},
    };
    const profile={};
    const cmd=new MetalCommands(gpu,{device:{profile}},()=>{},null);
    // 1. Verify 4 MiB uniform slab pool holds 16 x 256 KiB slabs without destroying any!
    const slabs=[];
    for(let i=0;i<16;i++)slabs.push(cmd.takeUniform(262144));
    for(const s of slabs)cmd.releaseTransient(s);
    assert.equal(destroyed,0,'16 x 256 KiB (4 MiB) slabs stay pooled under 4 MiB cap');
    assert.equal(cmd._uCount,16);
    const re=cmd.takeUniform(262144);
    assert.ok(slabs.includes(re),'recycled exact slab identity');
    assert.equal(profile.recycledUniforms,1);
    cmd.releaseTransient(re);

    // 2. Verify sampledView reuses pooled GPUTexture, cached TextureView, internal sample BindGroup,
    //    AND downstream cachedDynamicBindGroup across consecutive command buffers!
    const srcTex={
      handle:{id:'src',createView:()=>({id:'srcView'})},
      alphaOnly:true,format:'r8unorm',width:64,height:64,mips:1,slices:1,samples:1,volume:false,type:2,
    };
    const fixedLayout=dynamicPipelineLayout(gpu,'fixed:1');
    const slab=cmd.takeUniform(262144);
    const samp={id:'sampler'};
    const runFrame=()=>{
      const scratch=[];
      const render={
        cmd,scratch,reserve(){},
        encoder:{beginRenderPass:()=>({setPipeline(){},setBindGroup(){},draw(){},end(){}})},
      };
      const sv=sampledView(render,srcTex);
      const bg=cachedDynamicBindGroup(gpu,fixedLayout.bgl,slab,464,[
        {binding:0,resource:{buffer:slab,offset:0,size:464}},
        {binding:1,resource:sv},
        {binding:2,resource:samp},
      ],profile);
      for(const item of scratch)cmd.releaseTransient(item);
      return {sv,bg};
    };
    const f1=runFrame();
    const f2=runFrame();
    assert.equal(f1.sv,f2.sv,'persistent sampledView preserves stable TextureView identity across frames');
    assert.equal(f1.bg,f2.bg,'persistent sampledView keeps downstream cachedDynamicBindGroup 100% hot');
    assert.equal(texs,1,'only 1 expansion GPUTexture allocated across 2 frames');
    assert.equal(views,1,'only 1 expansion TextureView allocated across 2 frames');
    assert.equal(profile.recycledSampleTex,1,'expansion texture reused from persistent sample cache');

    // 3. Verify persistent 512 KiB uniform slabs & FB-copy textures keep cachedDynamicBindGroup 100% hot!
    const s1=cmd.getRenderUniformSlab(0,524288);
    const s2=cmd.getRenderUniformSlab(0,524288);
    assert.equal(s1.buffer,s2.buffer,'persistent slab 0 stays identical across frames');
    assert.equal(s1.persistent,true);
    const fb1=cmd.getRenderFbCopy('bgra8unorm',320,640,4,[]);
    const fb2=cmd.getRenderFbCopy('bgra8unorm',320,640,4,[]);
    assert.equal(fb1.tex,fb2.tex,'persistent fb copy stays identical across frames');
    assert.equal(profile.recycledFbCopies,1);
    const g1=cmd.getRenderGammaStorage(0,131072);
    const g2=cmd.getRenderGammaStorage(0,131072);
    assert.equal(g1.buffer,g2.buffer,'persistent gamma storage stays identical across frames');

    cmd.releaseTransient(slab);
    cmd.disposeTransients();
    assert.ok(destroyed>=20,'disposeTransients destroys all pooled + persistent slabs, fb copies, gamma and sample textures');
  }finally{
    globalThis.GPUBufferUsage=savedBuf;
    globalThis.GPUTextureUsage=savedTex;
  }
});

test('Tabphone v20 DirectMetalRam.readBatchShadowDirect diffs non-contiguous RAM directly against shadow with zero scratch copy',async()=>{
  const savedBuf=globalThis.GPUBufferUsage;
  globalThis.GPUBufferUsage={COPY_SRC:4,COPY_DST:8,VERTEX:32,INDEX:16,UNIFORM:64,STORAGE:128,INDIRECT:256};
  try{
    const ramSab=new SharedArrayBuffer(32*4096);
    const ramBytes=new Uint8Array(ramSab);
    const evictSab=new SharedArrayBuffer(8);
    const evictI32=new Int32Array(evictSab);
    // Scatter 16 guest pages across non-contiguous physical PFNs!
    const pfnMap=[7,2,14,4,19,1,11,8,25,3,16,6,21,9,13,5,27,10];
    for(let gp=0;gp<18;gp++){
      ramBytes.fill((gp*17+3)&0xff,pfnMap[gp]*4096,(pfnMap[gp]+1)*4096);
    }
    const link=new MetalLink({profile:{},wake(){}},()=>{});
    link.enableDirectRam(true);
    link.attachDirectRam(ramBytes,evictI32);
    // Pre-populate scattered PFN table for client 1 (guest pages 1..18 -> pfnMap[0..17]).
    const tbl=new Uint32Array(65536);
    for(let gp=0;gp<18;gp++)tbl[1+gp]=pfnMap[gp];
    link.pfnTables.set(1,tbl);
    link.directActive=true;
    link.directVerified=true;

    const writes=[];
    const gpu={
      limits:{maxStorageBufferBindingSize:128<<20},
      createBuffer:desc=>({size:desc.size,destroy(){}}),
      createCommandEncoder:()=>({copyBufferToBuffer(){},finish(){return {};}}),
      pushErrorScope(){},popErrorScope:()=>Promise.resolve(null),
      queue:{
        writeBuffer(handle,off,data){writes.push({handle,off,bytes:Uint8Array.from(data)});},
        submit(){},onSubmittedWorkDone:()=>Promise.resolve(),
      },
    };
    const profile={};
    const memory={id:1,link,device:{profile},validate(){},read:async()=>{throw Error('unexpected mailbox read');}};
    const cmd=new MetalCommands(gpu,memory,()=>{},null);
    const bufId=2**40+1,privId=2**40+2;
    await cmd.control(op(517,0,bufId,0,4096,65536));
    await cmd.control(op(516,0,privId,0,65536));
    const copyOp=(src,dst,len)=>Uint8Array.from([...op(3),...op(12288,src,dst,0,0,len),...op(4)]);

    // 1. First read of non-contiguous 64 KiB buffer: zero pooled scratch copy, uploads 64 KiB via sh!
    await cmd.execute(copyOp(bufId,privId,65536));
    assert.equal(link.directStats.pooledHits,0,'must not copy non-contiguous shadow buffer into scratch');
    assert.equal(link.directStats.zeroCopyHits,1);
    assert.equal(writes.length,1);
    assert.equal(writes[0].off,0);
    assert.equal(writes[0].bytes.length,65536);
    assert.equal(writes[0].bytes[0],(0*17+3)&0xff);
    assert.equal(writes[0].bytes[5*4096],(5*17+3)&0xff);

    // 2. Second read with identical scattered RAM: 0 writeBuffer calls, 0 scratch copies!
    writes.length=0;
    await cmd.execute(copyOp(bufId,privId,65536));
    assert.equal(writes.length,0,'unchanged non-contiguous 64 KiB buffer emits 0 writeBuffer calls');
    assert.equal(link.directStats.pooledHits,0);
    assert.equal(profile.shadowSkippedBytes,65536);

    // 3. Mutate 1 byte in scattered guest page 6 (pfnMap[6]=11): uploads ONLY that 4 KiB page!
    ramBytes[pfnMap[6]*4096+123]^=0xa5;
    writes.length=0;
    await cmd.execute(copyOp(bufId,privId,65536));
    assert.equal(writes.length,1);
    assert.equal(writes[0].off,6*4096);
    assert.equal(writes[0].bytes.length,4096);
    assert.equal(writes[0].bytes[123],((6*17+3)&0xff)^0xa5);
    assert.equal(link.directStats.pooledHits,0);

    // 4. Unaligned cross-page guest buffer (b.at = 4096 + 512, 64 KiB): bit-exact diff & upload!
    const unalignedId=2**40+3;
    await cmd.control(op(517,0,unalignedId,0,4096+512,65536));
    writes.length=0;
    await cmd.execute(copyOp(unalignedId,privId,65536));
    assert.equal(writes.length,1);
    assert.equal(writes[0].bytes[0],(0*17+3)&0xff);
    assert.equal(writes[0].bytes[4096-512],(1*17+3)&0xff);
    writes.length=0;
    await cmd.execute(copyOp(unalignedId,privId,65536));
    assert.equal(writes.length,0,'unchanged unaligned cross-page buffer skips 100%');
    ramBytes[pfnMap[2]*4096+17]^=0x3c;
    writes.length=0;
    await cmd.execute(copyOp(unalignedId,privId,65536));
    assert.equal(writes.length,1);
    assert.equal(writes[0].off,1*4096);
    assert.equal(writes[0].bytes.length,4096);
    cmd.close();
  }finally{
    globalThis.GPUBufferUsage=savedBuf;
  }
});

test('Tabphone v20 bindSamplers caches LOD-clamped GPUSamplers to keep cachedDynamicBindGroup hot',async()=>{
  const {bindSamplers}=await import('./metal-state.mjs');
  let created=0;
  const origState={id:'orig'};
  const original={
    kind:'sampler',mips:2,normalized:true,state:origState,
    descriptor:{minFilter:'linear',magFilter:'linear',mipmapFilter:'linear',lodMinClamp:0,lodMaxClamp:32},
  };
  const cmd={
    objects:new Map([[7,original]]),
    gpu:{createSampler:desc=>({id:'s'+(++created),desc})},
  };
  const makeClamp=(min,max)=>{
    const b=new Uint8Array(32),dv=new DataView(b.buffer);
    dv.setBigUint64(0,0n,true);dv.setBigUint64(8,1n,true);
    dv.setBigUint64(16,7n,true);dv.setFloat32(24,min,true);dv.setFloat32(28,max,true);
    return dv;
  };
  const tbl=new Map();
  // 1. Matching original LOD clamp reuses original GPUSampler with 0 allocations!
  bindSamplers(cmd,makeClamp(0,32),tbl,true);
  assert.equal(tbl.get(0).state,origState);
  assert.equal(created,0);
  // 2. New LOD clamp allocates once and caches across repeated calls!
  bindSamplers(cmd,makeClamp(0,4),tbl,true);
  const sA=tbl.get(0).state;
  assert.equal(created,1);
  bindSamplers(cmd,makeClamp(0,4),tbl,true);
  assert.equal(tbl.get(0).state,sA,'identical LOD clamp reuses cached GPUSampler');
  assert.equal(created,1);
  // 3. Distinct LOD clamp allocates separately without clobbering first entry!
  bindSamplers(cmd,makeClamp(1,8),tbl,true);
  const sB=tbl.get(0).state;
  assert.notEqual(sB,sA);
  assert.equal(created,2);
  bindSamplers(cmd,makeClamp(0,4),tbl,true);
  assert.equal(tbl.get(0).state,sA);
  assert.equal(created,2);

  // 4. Verify gpuView does not ping-pong def2dViews between a mipmapped parent and its mip-0 view!
  const {gpuView}=await import('./metal-view.mjs');
  let viewCreates=0;
  const handle={createView:opts=>({id:'v'+(++viewCreates),opts})};
  const alloc={mips:6,format:'rgba16float'};
  const parentTex={handle,allocation:alloc,format:'rgba16float',mips:6,baseMip:0,baseSlice:0,slices:1,volume:false};
  const childView={handle,allocation:alloc,format:'rgba16float',mips:1,baseMip:0,baseSlice:0,slices:1,volume:false};
  const vp1=gpuView(parentTex),vc1=gpuView(childView);
  const vp2=gpuView(parentTex),vc2=gpuView(childView);
  assert.equal(vp1,vp2,'mipmapped parent stays pinned in def2dViews');
  assert.equal(vc1,vc2,'mip-0 texture view stays cached in textureViews without ping-pong');
  assert.equal(viewCreates,2,'exactly 2 TextureViews created across alternating parent/child binds');
});

test('Tabphone v21 multi-memory Wasm SIMD128 ShadowWasmArena diffs scattered RAM at 50+ GiB/s with bit-exactness',async()=>{
  const savedBuf=globalThis.GPUBufferUsage;
  globalThis.GPUBufferUsage={COPY_SRC:4,COPY_DST:8,INDEX:16,VERTEX:32,UNIFORM:64,STORAGE:128,INDIRECT:256,MAP_READ:1};
  try{
    const wasmMem=new WebAssembly.Memory({initial:32,maximum:65536,shared:true});
    const ramBytes=new Uint8Array(wasmMem.buffer);
    const evictI32=new Int32Array(new SharedArrayBuffer(4));
    const pfnMap=[3,9,5,14,2,18,7,22,11,25,4,17,8,20,13,27,6,19];
    for(let gp=0;gp<18;gp++)ramBytes.fill((gp*29+11)&0xff,pfnMap[gp]*4096,(pfnMap[gp]+1)*4096);

    const link=new MetalLink({profile:null},()=>{});
    link.enableDirectRam(true);
    link.attachDirectRam(ramBytes,evictI32,wasmMem);
    assert.equal(typeof link._simdDiff,'function','multi-memory Wasm SIMD128 diff instantiated');

    // Verify ShadowWasmArena coalescing free-list + clean release
    const a1=link.allocShadowArena(16384);
    const a2=link.allocShadowArena(32768);
    assert.ok(a1&&a2&&a1.off===0&&a2.off===16384);
    link.freeShadowArena(a1.off,a1.len);
    link.freeShadowArena(a2.off,a2.len);
    assert.deepEqual(link._shadowArenaFree,[[0,1024*65536]],'adjacent freed shadow arena blocks coalesce cleanly');

    // Wire scattered PFN table and test bit-exact SIMD128 diff via readBatchShadowDirect
    const tbl=new Uint32Array(65536);
    for(let gp=0;gp<18;gp++)tbl[1+gp]=pfnMap[gp];
    link.pfnTables.set(1,tbl);
    link.directActive=true;
    link.directVerified=true;

    const writes=[];
    const gpu={
      limits:{maxStorageBufferBindingSize:128<<20},
      createBuffer:desc=>({size:desc.size,destroy(){}}),
      createCommandEncoder:()=>({copyBufferToBuffer(){},finish(){return {};}}),
      pushErrorScope(){},popErrorScope:()=>Promise.resolve(null),
      queue:{
        writeBuffer(handle,off,data){writes.push({handle,off,bytes:Uint8Array.from(data)});},
        submit(){},onSubmittedWorkDone:()=>Promise.resolve(),
      },
    };
    const profile={};
    const memory={id:1,link,device:{profile},validate(){},read:async()=>{throw Error('unexpected mailbox read');}};
    const cmd=new MetalCommands(gpu,memory,()=>{},null);
    const bufId=2**40+11,privId=2**40+12;
    await cmd.control(op(517,0,bufId,0,4096,65536));
    await cmd.control(op(516,0,privId,0,65536));
    const copyOp=(src,dst,len)=>Uint8Array.from([...op(3),...op(12288,src,dst,0,0,len),...op(4)]);

    // 1. Initial upload populates ShadowWasmArena
    await cmd.execute(copyOp(bufId,privId,65536));
    const bObj=cmd.objects.get(bufId);
    assert.ok(bObj._shadowArenaOff>=0,'shadow buffer placed in ShadowWasmArena');
    assert.equal(writes.length,1);

    // 2. Second pass hits Wasm SIMD128 diff across all 16 pages with 0 uploads!
    writes.length=0;
    await cmd.execute(copyOp(bufId,privId,65536));
    assert.equal(writes.length,0);
    assert.equal(link.directStats.simdDiffHits,16,'all 16 pages verified by Wasm SIMD128');
    assert.equal(link.directStats.simdDiffBytes,65536);

    // 3. Test bit-exactness on edge payloads: -0.0 vs +0.0 and distinct NaN bit-patterns!
    const f64View=new Float64Array(ramBytes.buffer,pfnMap[0]*4096,512);
    const u32View=new Uint32Array(ramBytes.buffer,pfnMap[0]*4096,1024);
    u32View[0]=0;u32View[1]=0; // +0.0
    u32View[2]=0x00000001;u32View[3]=0x7ff80000; // NaN payload 1
    await cmd.execute(copyOp(bufId,privId,65536));
    // Flip +0.0 -> -0.0 in lane 0: SIMD128 MUST detect the 1-bit sign flip!
    u32View[1]=0x80000000;
    writes.length=0;
    await cmd.execute(copyOp(bufId,privId,65536));
    assert.equal(writes.length,1,'SIMD128 detects +0.0 -> -0.0 sign-bit flip');
    assert.equal(writes[0].off,0);assert.equal(writes[0].bytes.length,4096);
    // Flip NaN payload 1 -> NaN payload 2: SIMD128 MUST detect the payload change!
    u32View[2]=0x00000002;
    writes.length=0;
    await cmd.execute(copyOp(bufId,privId,65536));
    assert.equal(writes.length,1,'SIMD128 detects distinct NaN bit-pattern payload');

    // 4. Test single-bit mutation at trailing edge offsets (15, 63, 4095)
    for(const byteOff of [15,63,4095]){
      ramBytes[pfnMap[4]*4096+byteOff]^=0x01;
      writes.length=0;
      await cmd.execute(copyOp(bufId,privId,65536));
      assert.equal(writes.length,1,'SIMD128 detects 1-bit mutation at offset '+byteOff);
      assert.equal(writes[0].off,4*4096);
    }

    // 5. Verify close() returns all ShadowWasmArena blocks cleanly
    cmd.close();
    assert.deepEqual(link._shadowArenaFree,[[0,1024*65536]],'cmd.close() returns all ShadowWasmArena memory');
  }finally{
    globalThis.GPUBufferUsage=savedBuf;
  }
});

test('Tabphone v21 enlarged persistent WebGPU pools hold 48 sampledView and 10 FB-copy textures with zero eviction',()=>{
  const savedTex=globalThis.GPUTextureUsage;
  globalThis.GPUTextureUsage={COPY_DST:2,TEXTURE_BINDING:4,RENDER_ATTACHMENT:16};
  try{
    let created=0,destroyed=0;
    const gpu={createTexture:desc=>({id:++created,desc,destroy(){destroyed++;}})};
    const profile={};
    const cmd=new MetalCommands(gpu,{device:{profile}},()=>{},null);
    const scratch=[];
    // Home Today View stress: 48 distinct sampledView textures + 10 distinct FB-copy textures
    const samples=[];
    for(let i=0;i<48;i++){
      const r=cmd.getRenderSampleTex(`rgba8unorm/128/128/1/1/${i}`,'rgba8unorm',128,128,1,1,65536,scratch);
      assert.equal(r.persistent,true);
      samples.push(r.tex);
    }
    const fbs=[];
    for(let i=0;i<10;i++){
      const r=cmd.getRenderFbCopy('rgba16float',512+i*16,512,8,scratch);
      assert.equal(r.persistent,true);
      fbs.push(r.tex);
    }
    assert.equal(created,58);
    assert.equal(destroyed,0,'zero LRU evictions across 48 sampledView + 10 FB-copy textures');
    assert.equal(scratch.length,0);
    // Second frame reuses 100% of handles (keeps WeakMap dynBgCache 100% hot!)
    for(let i=0;i<48;i++){
      assert.equal(cmd.getRenderSampleTex(`rgba8unorm/128/128/1/1/${i}`,'rgba8unorm',128,128,1,1,65536,scratch).tex,samples[i]);
    }
    for(let i=0;i<10;i++){
      assert.equal(cmd.getRenderFbCopy('rgba16float',512+i*16,512,8,scratch).tex,fbs[i]);
    }
    assert.equal(created,58,'0 new textures allocated on frame 2');
    assert.equal(profile.recycledSampleTex,48);
    assert.equal(profile.recycledFbCopies,10);
    cmd.disposeTransients();
    assert.equal(destroyed,58,'disposeTransients cleans up all persistent textures');
  }finally{
    globalThis.GPUTextureUsage=savedTex;
  }
});

test('Tabphone v22 supports 64-bit extended-range formats 552 (BGRA10_XR) and 553 (BGRA10_XR_sRGB)',async()=>{
  const {xrLayout}=await import('./metal-xr.mjs');
  const {texture}=await import('./metal-pipeline.mjs');
  const savedTex=globalThis.GPUTextureUsage;
  globalThis.GPUTextureUsage={COPY_SRC:1,COPY_DST:2,TEXTURE_BINDING:4,STORAGE_BINDING:8,RENDER_ATTACHMENT:16};
  try{
    // Validate xrLayout for 552 ('w40a' 0x77343061) and 553 ('w40m' 0x7734306d)
    const makeFacts=(fourcc,w,h)=>{
      const buf=new ArrayBuffer(160),dv=new DataView(buf);
      dv.setUint32(120,fourcc,true);dv.setUint32(124,0,true);
      dv.setUint32(128,w,true);dv.setUint32(132,h,true);
      return dv;
    };
    const l552=xrLayout(makeFacts(0x77343061,16,8),552,16,8,0,128,1024);
    assert.equal(l552.alpha,0);assert.equal(l552.stride,0);assert.equal(l552.end,1024);
    const l553=xrLayout(makeFacts(0x7734306d,16,8),553,16,8,0,128,1024);
    assert.equal(l553.alpha,0);assert.equal(l553.stride,0);assert.equal(l553.end,1024);
    // Reject mismatched FourCC for 552/553
    assert.throws(()=>xrLayout(makeFacts(0x77333072,16,8),552,16,8,0,128,1024),/BGRA10_XR/);
    assert.throws(()=>xrLayout(makeFacts(0x77333072,16,8),553,16,8,0,128,1024),/BGRA10_XR/);

    // Validate private op=519 and linear op=539 creation for 552 & 553
    const objects=new Map([[10,{kind:'buffer',size:4096}]]);
    const created=[];
    const fakeCmd={
      allocated:0,capacity:1<<24,objects,
      gpu:{features:new Set(),limits:{maxTextureDimension3D:2048,maxTextureArrayLayers:256},
        createTexture:d=>{created.push(d);return {destroy(){}};}}
    };
    for(const [id,fmt] of [[101,552],[102,553]]){
      const b=new ArrayBuffer(112),dv=new DataView(b);
      dv.setUint32(56,fmt,true);dv.setUint32(60,2,true);dv.setUint32(64,16,true);dv.setUint32(68,8,true);
      dv.setUint32(72,1,true);dv.setUint32(76,1,true);dv.setUint32(80,1,true);dv.setUint32(84,1,true);
      texture(fakeCmd,id,dv,519);
      const t=objects.get(id);
      assert.equal(t.format,'rgba16float');assert.equal(t.xr,true);assert.equal(t.xr64,true);
      assert.equal(t.xrSrgb,fmt===553);
    }
    assert.equal(created.length,2);
  }finally{
    globalThis.GPUTextureUsage=savedTex;
  }
});

test('Tabphone v25 persistent uniform slab never shrinks/destroys & sample pool holds 384 textures',async()=>{
  const {MetalCommands}=await import('./metal-commands.mjs');
  const savedBuf=globalThis.GPUBufferUsage;
  const savedTex=globalThis.GPUTextureUsage;
  globalThis.GPUBufferUsage={COPY_SRC:4,COPY_DST:8,UNIFORM:64,STORAGE:128};
  globalThis.GPUTextureUsage={COPY_SRC:1,COPY_DST:2,TEXTURE_BINDING:4,STORAGE_BINDING:8,RENDER_ATTACHMENT:16};
  try{
    let createdBufs=0,destroyedBufs=0,createdTexs=0,destroyedTexs=0;
    const profile={};
    const gpu={
      createBuffer:({size})=>{createdBufs++;return {size,destroy(){destroyedBufs++;}};},
      createTexture:({size,format})=>{createdTexs++;return {size,format,destroy(){destroyedTexs++;}};},
    };
    const cmd=new MetalCommands(gpu,{device:{profile}},()=>{});
    // Slab rounds up to >= 65536 and NEVER shrinks/destroys when smaller sizes are requested
    const a=cmd.getRenderUniformSlab(0,4096);
    assert.equal(a.buffer._persistSize,65536);
    const b=cmd.getRenderUniformSlab(0,16384);
    assert.equal(a.buffer,b.buffer,'smaller or <= capacity reuses identical GPUBuffer handle');
    assert.equal(destroyedBufs,0);
    const c=cmd.getRenderUniformSlab(0,524288);
    assert.equal(c.buffer._persistSize,524288);
    assert.equal(destroyedBufs,1,'grows cleanly when exceeding capacity');
    const d=cmd.getRenderUniformSlab(0,4096);
    assert.equal(c.buffer,d.buffer,'never shrinks back down from 512 KiB slab');
    assert.equal(destroyedBufs,1);
    assert.equal(profile.recycledUniforms,2);
    // Persistent sample texture pool retains > 256 (up to 384) entries without evicting
    const scratch=[];
    for(let i=0;i<300;i++){
      cmd.getRenderSampleTex(`tex-${i}`,'bgra8unorm',32,32,1,1,4096,scratch);
    }
    assert.equal(scratch.length,0,'300 sample textures fit inside v25 384-entry persistent pool');
    const hit0=cmd.getRenderSampleTex('tex-0','bgra8unorm',32,32,1,1,4096,scratch);
    assert.equal(hit0.persistent,true);
    assert.equal(profile.recycledSampleTex,1);
    cmd.disposeTransients();
    assert.equal(destroyedBufs,2);
    assert.equal(destroyedTexs,300);
  }finally{
    globalThis.GPUBufferUsage=savedBuf;
    globalThis.GPUTextureUsage=savedTex;
  }
});
