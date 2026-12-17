import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {check,operations,u64,u32,view} from './metal-wire.mjs';
import {VirtualMetal} from './virtual-metal.mjs';
import {MetalCommands,ranges} from './metal-commands.mjs';
import {colorTarget} from './metal-pipeline.mjs';
import {MetalLink} from './guest-metal.mjs';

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
  assert.equal(u32(view(info),176+16),0);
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
  await assert.rejects(cmd.execute(Uint8Array.from([...op(5,id,value),...op(2)])),/unsupported/);
  assert.equal(cmd.objects.get(id).value,0n);
  assert.equal(gpu.count,0);
  assert.equal((await cmd.execute(op(5,id,value))).get(id),value);
  await cmd.execute(op(6,id,value));
  assert.equal(gpu.count,2);
  cmd.close();assert.equal(cmd.objects.size,0);
});

test('Metal mailbox bounds, response order and owner',()=>{
  const link=new MetalLink({},()=>{}),header=new Uint8Array(4096);
  assert.throws(()=>link.access(0,header,true),/Invalid Metal packet/);
  assert.throws(()=>link.access(4096+(1<<20)-1,header,true),/boundary/);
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
