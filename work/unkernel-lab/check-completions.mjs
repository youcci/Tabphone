// SPDX-License-Identifier: AGPL-3.0-only
// Compile the relay's actual ring writer as a test-only Wasm module. Feed
// it bytes from the real MetalLink and compare with the original JS writer.
import {build} from 'esbuild';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {adapter} from './adapter.mjs';
import {VirtualMetal as Reference} from '../app/virtual-metal.mjs';

process.chdir(fileURLToPath(new URL('.',import.meta.url)));
process.env.LAB_COMPLETIONS='1';
const real=await build({stdin:{resolveDir:process.cwd(),contents:
  "export {VirtualMetal} from '../app/virtual-metal.mjs';export {MetalLink} from '../app/guest-metal.mjs';"},
  format:'esm',bundle:true,plugins:[adapter],write:false});
const {VirtualMetal,MetalLink}=await import('data:text/javascript;base64,'+Buffer.from(real.outputFiles[0].contents).toString('base64'));
const module=execFileSync(process.env.LINUX_CLANG||'/opt/homebrew/opt/llvm/bin/clang',
 ['--target=wasm32','-O2','-Wall','-Werror','-ffreestanding','-nostdlib','-fno-builtin','-matomics','-mbulk-memory',
  '-Wl,--no-entry,--export=publish,--shared-memory,--initial-memory=262144,--max-memory=262144','-x','c','-','-o','-'],
 {input:`
typedef unsigned int u32;
typedef unsigned long long u64;
typedef unsigned char u8;
enum { Inline=496, Fds=65, Region=256*1024*1024 };
#include "completion.h"
u32 publish(u8 *base,u32 at,const u32 *req,u32 len){return complete_ring(base,at,req,len);}`});
const {memory,publish}=(await WebAssembly.instantiate(module)).instance.exports;
const pos=96<<10,base=128<<10,at=4096,slot=3;
const control=new Uint8Array(memory.buffer,pos,512),words=new Uint32Array(memory.buffer,pos,128);
const data=new Uint8Array(memory.buffer,base,32768),original=new Uint8Array(data.length);
const descriptor=readFileSync('../virtual-metal/device.igdv');
const q={complete:at,outSize:256,pending:[]};
const queue=bytes=>new BigUint64Array(bytes.buffer,bytes.byteOffset+at,9);
function event(tag,len,seq){
  const bytes=new Uint8Array(len).fill(seq);
  new Uint32Array(bytes.buffer).set([tag,len]);
  return bytes;
}
const scheduled=event(1029,24,7),signal=event(1025,32,8),done=event(1024,48,9);
function initialize(start,consumed=start){
  data.fill(0xa5);queue(data)[0]=BigInt(start);queue(data)[1]=987n;queue(data)[8]=BigInt(consumed);
  original.set(data);
}
async function setup(Engine,bytes){
  const device=new Engine({},descriptor,()=>{});
  const link=new MetalLink(device,()=>{});link.slot=slot;
  const open=new Uint8Array(176);
  new Uint32Array(open.buffer).set([0x4b4c4749,2]);
  assert.equal((await device.packet(link,slot,open)).region,1);
  const c=device.clients.get(1);
  c.blocks.set(at,8192);
  link.old=0;
  link.read=(id,start,len)=>{link.old++;return bytes.slice(start,start+len);};
  link.write=(id,start,b)=>{link.old++;bytes.set(b,start);};
  device.profile={sentBytes:0,receivedBytes:0};
  return c;
}
const old=await setup(Reference,original),client=await setup(VirtualMetal,data);
function relay({mapped=true,mutate=()=>{}}={}){
  const link=client.link;
  link.access(0,control,false);
  const [opcode,n,id,start,size,wake]=words;
  assert.equal(opcode,11);assert.ok(n<=496);assert.equal(id,1);
  assert.equal(start,at);assert.equal(size,q.outSize);
  mutate(words);
  const status=publish(mapped?base:0,start,pos+16,n);
  const payload=wake?Uint8Array.from(control.subarray(n+16-176,n+16)):null;
  // Acknowledge only after the relay has written the guest ring.
  words.set([11,4,slot,0,status]);
  link.access(0,control,true);
  return {wake,payload,status};
}

test('match the original publication at all offsets, including eight-byte pads and signal-only prefixes',async()=>{
  for(const [events,seq] of [[[scheduled,signal,done],19],[[signal],0],[[scheduled,signal],null],[[done],20]]){
    for(const size of [256,512,1024]){
      q.outSize=size;
      for(let i=0;i<size;i+=8){
        initialize(2**36+size+i);
        const waiting=i%16===0;
        if(waiting)client.waiting.add(9);
        await old.complete(q,events,seq);
        const pending=client.complete(q,events,seq);
        const {status,wake,payload}=relay();
        assert.ok(status<4);
        assert.equal(wake,waiting?9:0);
        if(wake){
          const expected=new Uint8Array(176),v=new DataView(expected.buffer);
          v.setUint32(4,1,true);v.setBigUint64(48,BigInt(old.wakes),true);
          assert.deepEqual(payload,expected);
        }
        await pending;
        assert.equal(client.waiting.size,0);
        assert.equal(client.wakes,old.wakes);
        assert.equal(Buffer.compare(data,original),0,'queue mismatch at offset '+i);
      }
    }
  }
  q.outSize=256;
  assert.equal(client.device.profile.shortPads,old.device.profile.shortPads);
  assert.equal(client.device.profile.completionWraps,old.device.profile.completionWraps);
  assert.equal(client.device.profile.combinedCompletions,896);
  assert.equal(client.device.profile.combinedWakes,448);
  assert.equal(client.link.old,0);
});

test('reject a full or invalid ring and malformed later records without partial publication',async()=>{
  client.waiting.add(5);
  const before=client.wakes;
  for(const [start,consumed,mutate,code] of [
    [248,40,null,4],[256,264,null,16],[249,8,null,16],[2**53-8,2**53-8,null,16],
    [0,0,w=>w[8+24/4+1]=64,16],[0,0,w=>w[4]=512+1,16],
    [0,0,w=>w[5]=65,16],[0,0,w=>w[8]=42,16],
  ]){
    initialize(start,consumed);
    const pending=client.complete(q,[scheduled,done],7);
    assert.equal(relay(mutate?{mutate}:{}).status,code);
    await assert.rejects(pending,code===4?/ring full/:/Rejected/);
    assert.equal(client.wakes,before);
    assert.equal(client.waiting.size,1);
    assert.equal(Buffer.compare(data,original),0);
  }
  client.waiting.clear();
});

test('no wake ahead of queued work, no reordering of multiple waiters, and exact fit of the last sector byte',async()=>{
  for(const [pending,waiters] of [[[1],[9]],[[],[9,10]],[[],[9]]]){
    q.outSize=512;initialize(0);client.waiting=new Set(waiters);
    // 304 record bytes fit without a wake. With a wake this exactly fills 496.
    const events=[scheduled,scheduled,...Array(8).fill(signal)];
    const p=client.complete({...q,pending},events,8);
    const {wake,status}=relay();
    const immediate=!pending.length&&waiters.length===1;
    assert.equal(wake,immediate?9:0);assert.equal(status,0);
    await p;assert.equal(client.waiting.size,immediate?0:waiters.length);
    await old.complete(q,events,8);
    assert.equal(Buffer.compare(data,original),0);
  }
  client.waiting.clear();q.outSize=256;
});

test('retain original path for long batches or unavailable mappings, and check grants before posting',async()=>{
  q.outSize=1024;
  for(const events of [[done],Array(16).fill(signal)]){
    initialize(984);
    await old.complete(q,events,8);
    const n=client.link.old;
    const pending=client.complete(q,events,8);
    if(events.length===1)assert.equal(relay({mapped:false}).status,8);
    await pending;
    assert.equal(Buffer.compare(data,original),0);
    assert.ok(client.link.old>n);
  }
  client.blocks.clear();
  await assert.rejects(client.complete(q,[done],99),/unmapped/);
  assert.equal(client.link.answer,null);
  assert.equal(publish(base,256*1024*1024-256,pos+16,64),16);
  assert.equal(publish(base,at,pos+16,17),16);
});
