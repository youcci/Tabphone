import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Panel,inputPacket,displayOptions} from './panel.mjs';
import {pageDisk} from '../Vetro/web/node/page-disk.mjs';

test('fragmented panel frames, power and sensor notifications',()=>{
  const all=[];
  const panel=new Panel(m=>all.push(m));
  const stream=Buffer.concat([
    Buffer.from(new Uint32Array([0x52534449,1,7,0,0x57504449,1,15,0,0x42464449,2,1,300]).buffer),
    Buffer.from([255,0,0,255,1,2,3,4]),
    Buffer.from(new Uint32Array([0x57504449,0,15,0]).buffer)
  ]);
  for(let i=0;i<stream.length;i+=3)panel.feed(stream.subarray(i,i+3));
  assert.equal(all.length,3);
  assert.deepEqual(all[0],{type:'power',on:true,hz:15});
  assert.equal(all[1].seq,300);
  assert.deepEqual([...new Uint8Array(all[1].pixels)],[255,0,0,255,1,2,3,4]);
  assert.equal(all[2].on,false);
  assert.throws(()=>panel.feed(new Uint8Array(new Uint32Array([0x42464449,99999,0,0]).buffer)),/Unexpected/);
});

test('default uses the system display and reduced mode preserves the phone layout',()=>{
  assert.equal(displayOptions(),'--refresh 15');
  assert.equal(displayOptions(false),displayOptions());
  const [,w,h,scale]=displayOptions(true).match(/^--phone-display (\d+)x(\d+)@(\d+) --refresh 10$/);
  assert.deepEqual([w/scale,h/scale],[1170/3,2532/3]);
  assert.equal(+scale,2);
});

test('Panel requests only guest-owned pictures when the GPU presents its own frames',()=>{
  for(const hostPictures of [false,true]){
    const bytes=Buffer.from(inputPacket({hostPictures}));
    assert.equal(bytes.length,20);
    assert.equal(bytes.toString('ascii',0,4),'IDNP');
    assert.equal(bytes.readUInt32LE(4),+!hostPictures);
    assert.ok(bytes.subarray(8).every(x=>x===0));
  }
});

test('touch and HID packet shape',()=>{
  const t=Buffer.from(inputPacket({finger:1,phase:2,x:.5,y:.25}));
  assert.equal(t.toString('ascii',0,4),'IDTC');
  assert.equal(t.readUInt32LE(4),1);assert.equal(t.readUInt32LE(8),2);
  assert.equal(t.readFloatLE(12),.5);assert.equal(t.readFloatLE(16),.25);
  const k=Buffer.from(inputPacket({key:64,down:true}));
  assert.equal(k.toString('ascii',0,4),'IDKY');
  assert.deepEqual([4,8,12,16].map(i=>k.readUInt32LE(i)),[12,64,1,0]);
});

test('temporary disk spans multiple chunks and never aliases guest memory',()=>{
  const memory=new WebAssembly.Memory({initial:1});
  const disk=pageDisk(()=>memory);
  const input=new Uint8Array(memory.buffer,0,32768);
  input.fill(23);
  disk.page_write(0,2n**31n-1024n,0,32768);
  input.fill(3);
  memory.grow(1);
  disk.page_read(0,2n**31n-2048n,100,34816);
  const buf=new Uint8Array(memory.buffer,100,34816);
  assert.ok(buf.slice(0,1024).every(b=>b===0));
  assert.ok(buf.slice(1024,33792).every(b=>b===23));
  assert.ok(buf.slice(33792).every(b=>b===0));
});

import {LocalDisks} from '../Vetro/web/node/page-disk.mjs';
import {saveVM,restoreVM,readConfig} from './checkpoint.mjs';
function sparseDisk(size=64*2**30){
  return {size,slice:(start,end)=>({start,end:Math.min(size,end)})};
}
const patterned=({start,end})=>new Uint8Array(end-start).fill(Math.floor(start/2**32)+1);
test('disk cache refreshes revisited framework pages and gives overlay writes priority',()=>{
  const file=sparseDisk(),chunk=128*1024,buf=new Uint8Array(4096);
  const disk=new LocalDisks([null,file,file],patterned,2);
  for(const at of [0,chunk,4096,2*chunk,0])disk.transfer(2,at,buf,false);
  assert.equal(disk.bytesRead,3*chunk);
  disk.transfer(2,0,new Uint8Array(4096).fill(42),true);
  disk.transfer(2,0,buf,false);
  assert.ok(buf.every(x=>x===42));
  disk.transfer(1,0,buf,false);
  assert.equal(disk.bytesRead,4*chunk);
  assert.equal(buf[0],1);
  assert.equal(disk.cache.size,2);
});
test('64 GiB data file preserves untouched bytes and never aliases low addresses',()=>{
  const base=sparseDisk();
  const disk=new LocalDisks([null,base,base],patterned);
  const at=17*2**32/2-512;
  const buf=new Uint8Array(8192);
  disk.transfer(2,at,buf,false);
  assert.ok(buf.every(n=>n===9));
  disk.transfer(2,at,new Uint8Array(1024).fill(91),true);
  disk.transfer(2,at-512,buf,false);
  assert.deepEqual([...new Set(buf)],[9,91]);
  assert.ok(buf.subarray(512,1536).every(n=>n===91));
  assert.equal(disk.dirty,8192);
  disk.transfer(2,at%2**32,buf,false);
  assert.ok(buf.every(n=>n===1));
  assert.throws(()=>disk.transfer(1,at,buf,true),/Invalid/);
  assert.throws(()=>disk.transfer(2,base.size-1024,buf,false),/Invalid/);
});
test('checkpoint preserves sparse swap and data, verifies input metadata',async()=>{
  const base=sparseDisk();
  const meta=['Image','rootfs.img','data.img'].map(name=>({name,size:base.size,lastModified:100}));
  const config={cpus:4,epoch:300,compact:true,panelReady:true};
  const source=new LocalDisks([null,base,base],patterned);
  const dest=new LocalDisks([null,base,base],patterned);
  source.transfer(0,2**31,new Uint8Array(512).fill(101),true);
  source.transfer(2,2**35,new Uint8Array(513*4096).fill(103),true);
  const vm={
    snapshotSaveTo(callback){
      callback(new Uint8Array(42).fill(1),36);
      callback(new Uint8Array(36).fill(9),0);
      return 78;
    },
    snapshotRestoreStream(n,load){
      assert.equal(n,78);
      const buf=new Uint8Array(n);
      load(buf,0);
      assert.ok(buf.subarray(0,36).every(n=>n===9));
      assert.ok(buf.subarray(36).every(n=>n===1));
    }
  };
  const b=saveVM(vm,source,meta,config);
  const contents=new Uint8Array(await b.arrayBuffer());
  const file={size:b.size,slice:(i,j)=>contents.slice(i,j)};
  const read=x=>x;
  assert.deepEqual(readConfig(file,read),config);
  assert.deepEqual(restoreVM(vm,dest,meta,file,read),config);
  assert.deepEqual(dest.layers,source.layers);
  assert.throws(()=>restoreVM(vm,dest,meta,{...file,size:b.size-1},read),/Invalid/);
  meta[1].lastModified++;
  assert.throws(()=>restoreVM(vm,dest,meta,file,read),/changed/);
});
test('TAB3 keeps equal pages private on write and checks references and collisions',async()=>{
  const files=['Image','rootfs.img','data.img'].map(name=>({name,size:65536,lastModified:12}));
  const disks=new LocalDisks(files), config={cpus:4,epoch:55};
  const vm={
    jitHot:()=>new Uint8Array(9).fill(42),
    snapshotSaveTo(callback){callback(new Uint8Array(64),0);return 64;},
    snapshotRestoreStream(n,load){load(new Uint8Array(n),0);}
  };
  for(const id of [0,2]){
    for(const i of [0,1,7,10])disks.transfer(id,4096*i,new Uint8Array(4096).fill(7+id),true);
    // Last byte is outside the sampled hash.
    disks.transfer(id,4096*11-1,new Uint8Array([19]),true);
  }
  const b=saveVM(vm,disks,files,config);
  const bytes=new Uint8Array(await b.arrayBuffer());
  const header=JSON.parse(new TextDecoder().decode(bytes.subarray(0,bytes.indexOf(0))));
  assert.equal(header.version,'TAB3');
  assert.deepEqual(header.counts,[2,2]);
  assert.deepEqual(header.copies,[2,2]);
  const restore=()=>{
    const dest=new LocalDisks(files);
    const file={size:b.size,slice:(i,j)=>bytes.subarray(i,j)};
    assert.deepEqual(readConfig(file,x=>x),config);
    restoreVM(vm,dest,files,file,x=>x,h=>assert.deepEqual(h,vm.jitHot()));
    return dest;
  };
  const dest=restore();
  assert.deepEqual(dest.layers,disks.layers);
  for(const id of [0,2]){
    const layer=dest.layers[id];
    assert.equal(layer.get(0),layer.get(1));
    dest.transfer(id,0,new Uint8Array(4096).fill(3),true);
    dest.transfer(id,4097,new Uint8Array([8]),true);
    assert.equal(layer.get(0)[1],3);
    assert.equal(layer.get(1)[0],7+id);
    assert.equal(layer.get(1)[1],8);
    assert.equal(layer.get(7)[1],7+id);
    assert.equal(layer.get(10).at(-1),19);
  }
  const view=new DataView(bytes.buffer);
  const at=4096+64+2*4100;
  for(const [index,prior] of [[1,6],[1,1],[0,0],[3*2**18,0]]){
    view.setUint32(at,index,true);
    view.setUint32(at+4,prior,true);
    assert.throws(restore,/Invalid/);
  }
});
test('restore reuses bounded translation hints and rejects invalid sizes',async()=>{
  const files=['Image','rootfs.img','data.img'].map(name=>({name,size:8192,lastModified:12}));
  const disks=new LocalDisks(), config={cpus:4,epoch:55};
  const hints=Uint8Array.from({length:18},(_,i)=>i);
  const vm={
    jitHot:()=>hints,
    snapshotSaveTo(callback){callback(new Uint8Array(64),0);return 64;},
    snapshotRestoreStream(n,load){load(new Uint8Array(n),0);}
  };
  const b=saveVM(vm,disks,files,config);
  const bytes=new Uint8Array(await b.arrayBuffer());
  const file={size:b.size,slice:(i,j)=>bytes.slice(i,j)};
  let received=null;
  assert.deepEqual(restoreVM(vm,disks,files,file,x=>x,data=>{received=data;}),config);
  assert.deepEqual(received,hints);
  const header=JSON.parse(new TextDecoder().decode(bytes.subarray(0,bytes.indexOf(0))));
  for(const length of [1,-9,131073*9]){
    bytes.fill(0,0,4096);
    bytes.set(new TextEncoder().encode(JSON.stringify({...header,hints:length})));
    file.size=b.size-hints.length+length;
    assert.throws(()=>restoreVM(vm,disks,files,file,x=>x),/Invalid/);
  }
  delete header.hints;
  bytes.fill(0,0,4096);
  bytes.set(new TextEncoder().encode(JSON.stringify(header)));
  file.size=b.size-hints.length;
  assert.deepEqual(restoreVM(vm,disks,files,file,x=>x,()=>assert.fail()),config);
});
test('large multi-core saves sample complete records across the address range',async()=>{
  const files=['Image','rootfs.img','data.img'].map(name=>({name,size:8192,lastModified:12}));
  const keys=131072*2+3,hot=new Uint8Array(keys*9),records=new DataView(hot.buffer);
  for(let i=0;i<keys;i++){
    records.setUint32(i*9,i,true);
    hot[i*9+7]=i>=keys/2?255:0;
    hot[i*9+8]=i&7;
  }
  const vm={
    jitHot:()=>hot,
    snapshotSaveTo(callback){callback(new Uint8Array(64),0);return 64;},
    snapshotRestoreStream(n,load){load(new Uint8Array(n),0);}
  };
  const b=saveVM(vm,new LocalDisks(),files,{cpus:4,epoch:55});
  const bytes=new Uint8Array(await b.arrayBuffer());
  let got;
  restoreVM(vm,new LocalDisks(),files,{size:b.size,slice:(i,j)=>bytes.slice(i,j)},x=>x,data=>{got=data;});
  assert.equal(got.length,131072*9);
  for(const i of [0,1,65535,65536,131071]){
    const k=Math.floor(i*keys/131072);
    assert.deepEqual(got.slice(9*i,9*i+9),hot.slice(9*k,9*k+9));
  }
});
test('optional capacity check exceeds the previous 512 MiB limit', {skip:!process.env.LARGE},()=>{
  const disk=new LocalDisks([null,null,sparseDisk()],patterned);
  const buf=new Uint8Array(1024*1024);
  for(let i=0;i<576;i++)disk.transfer(2,2**34+i*buf.length,buf.fill(i&255),true);
  assert.equal(disk.dirty,576*1024*1024);
  disk.transfer(2,2**34+575*buf.length,buf,false);
  assert.ok(buf.every(n=>n===63));
});

import {PanelInput} from './panel.mjs';
test('guest timing survives fast taps, short writes and long gestures',()=>{
  const stream=new PanelInput();
  const messages=[];
  let bytes=Buffer.alloc(0);
  const socket={send(part){
    const size=Math.min(11,part.length);
    bytes=Buffer.concat([bytes,part.subarray(0,size)]);
    if(bytes.length===20){messages.push(bytes);bytes=Buffer.alloc(0);}
    return size;
  }};
  stream.push({phase:0,x:0,y:1});
  for(let i=1;i<=2000;i++)stream.push({phase:1,x:0,y:1-i/2000});
  stream.push({phase:2,x:0,y:0});
  assert.ok(stream.queue.length<=12);
  for(let i=0;i<100;i++)stream.pump(socket,1);
  assert.equal(messages.length,1);
  for(let i=0;i<40;i++)stream.pump(socket,1+i*.01);
  assert.equal(messages[0].readUInt32LE(8),0);
  assert.equal(messages.at(-1).readUInt32LE(8),2);
  assert.equal(messages.at(-2).readFloatLE(16),0);
  stream.push({key:64,down:true});stream.push({key:64,down:false});
  for(let i=0;i<10;i++)stream.pump(socket,2);
  assert.equal(messages.at(-1).readUInt32LE(12),1);
  for(let i=0;i<10;i++)stream.pump(socket,2.1);
  assert.equal(messages.at(-1).readUInt32LE(12),0);
});
import {swipeUp,BootWake} from './panel.mjs';
test('one click sends a complete swipe from the very bottom of the glass',()=>{
  const stream=new PanelInput();
  swipeUp(stream);
  const packets=[];
  const socket={send(part){packets.push(Buffer.from(part));return part.length;}};
  for(let i=0;i<200;i++)stream.pump(socket,i*.001);
  assert.equal(packets.length,14);
  assert.equal(packets[0].readUInt32LE(8),0);
  assert.ok(packets[0].readFloatLE(16)>.995);
  assert.equal(packets.at(-1).readUInt32LE(8),2);
  assert.ok(packets.at(-1).readFloatLE(16)<.4);
});
test('cold boot wakes at most once and respects later sleep and manual controls',()=>{
  const off={type:'power',on:false},frame={type:'frame'};
  for(const mode of ['cold','resumed','second frame','already awake']){
    const wake=new BootWake();
    wake.observe(frame,1);wake.observe(off,5);
    if(mode==='resumed')wake.cancelled=true;
    if(mode==='second frame')wake.observe(frame,5.1);
    if(mode==='already awake')wake.observe({...off,on:true},5.1);
    assert.ok(!wake.due(5.5));
    assert.equal(wake.due(6.1),mode==='cold');
    assert.ok(!wake.due(8));
  }
});

test('panel uses returned buffers only for the next matching frame',()=>{
  const frames=[];
  const panel=new Panel((frame,list)=>frames.push(structuredClone(frame,{transfer:list})));
  const header=w=>new Uint8Array(new Uint32Array([0x42464449,w,1,1]).buffer);
  panel.feed(header(2));
  panel.feed(Uint8Array.of(1,2,3));
  const spare=new ArrayBuffer(8);
  panel.recycle(spare);
  panel.feed(Uint8Array.of(4,5,6,7,8));
  assert.equal(spare.byteLength,8);
  panel.feed(header(2));
  panel.feed(new Uint8Array(8).fill(10));
  assert.equal(spare.byteLength,0);
  assert.deepEqual([...new Uint8Array(frames[0].pixels)],[1,2,3,4,5,6,7,8]);
  assert.ok(new Uint8Array(frames[1].pixels).every(v=>v===10));
  panel.recycle(frames[0].pixels);
  panel.feed(header(1));
  panel.feed(new Uint8Array(4).fill(2));
  assert.equal(frames[2].pixels.byteLength,4);
});

import {readSwap} from './swap.mjs';
import {recover} from './display.mjs';

test('SwapEnd carries native padded BGRA and survives coordinator reuse',()=>{
  const memory={buffer:new SharedArrayBuffer(4096)};
  const wasm={memory,vetro_swap_take:()=>64};
  const header=new Uint32Array(memory.buffer,64,8);
  header.set([5,998,45,1,2,8,0,12]);
  const source=new Uint8Array(memory.buffer,96,12);
  source.set([7,6,5,4,0,0,0,0,1,2,3,20]);
  const panel=new Panel(()=>{});
  const spare=new ArrayBuffer(12);
  panel.recycle(spare);
  const c=readSwap(wasm,panel);
  source.fill(0);
  assert.equal(c.pixels,spare);
  assert.equal(panel.spare,null);
  assert.equal(c.swap,998);
  assert.equal(c.surface,45);
  assert.equal(c.format,'bgra8unorm');
  assert.deepEqual([...recover(c)],[5,6,7,255,3,2,1,255]);
  assert.deepEqual([...recover({...c,format:'rgba8unorm'})],[7,6,5,4,1,2,3,20]);
  for(const [field,bad] of [[0,6],[2,0],[3,0],[4,4097],[5,3],[6,2],[7,11]]){
    const orig=header[field];header[field]=bad;
    assert.throws(()=>readSwap(wasm,panel),/Invalid IOSurface/);
    header[field]=orig;
  }
  wasm.vetro_swap_take=()=>0;
  assert.equal(readSwap(wasm,panel),undefined);
});

test('Software recovery clamps signed, nonfinite and subnormal RGhA components',()=>{
  const pixels=new Uint16Array([0x3800,0x3c00,0x8001,0,0xffff,0x7c00,1,0]).buffer;
  assert.deepEqual([...recover({pixels,w:2,h:1,format:'rgba16float',stride:16})],
                   [128,255,0,255,0,255,0,255]);
});

import {sizes,makeSlot,blendImport,MAX_PIXELS,CONTROL,OFF,
        OVER,EXPAND,SAMPLE,MASK,PACK,MATRIX,TINT,SAMPLE_HALF,MERGE_TABLE,LUMA_TABLE} from '../Vetro/web/node/blend.mjs';

test('render job extents account for every neighbor and packed component',()=>{
  assert.deepEqual(sizes(OVER,13),{input:104,output:52});
  assert.deepEqual(sizes(PACK,511),{input:4088,output:2044});
  assert.deepEqual(sizes(EXPAND,257),{input:514,output:1028});
  assert.deepEqual(sizes(MATRIX,1),{input:48,output:12});
  assert.deepEqual(sizes(MATRIX,128*128),{input:131112,output:196608});
  assert.deepEqual(sizes(MERGE_TABLE,65536),{input:4,output:1048576});
  for(const n of [1,65535,65537,NaN])assert.equal(sizes(MERGE_TABLE,n),undefined);
  assert.deepEqual(sizes(LUMA_TABLE,65536),{input:4,output:262144});
  for(const n of [1,65535,65537,NaN])assert.equal(sizes(LUMA_TABLE,n),undefined);
  const capacity=makeSlot().byteLength-CONTROL;
  for(const op of [OVER,EXPAND,SAMPLE,MASK,PACK,MATRIX,TINT,SAMPLE_HALF]){
    const max=op===SAMPLE||op===MASK||op===SAMPLE_HALF||op===TINT?4096:op===MATRIX?16384:MAX_PIXELS;
    const {input,output}=sizes(op,max);
    assert.ok(input<=capacity && output<=capacity);
    if(op===TINT){assert.equal(input,80+4*max);assert.equal(output,8*max);}
    else if(op===SAMPLE_HALF)assert.equal(input,9*output);
    else if(max===4096)assert.equal(input,5*output);
    for(const n of [max+1,-1,0,1.25,NaN])assert.equal(sizes(op,n),undefined);
  }
  assert.equal(sizes(99,1),undefined);
});

test('disabled or invalid rendering work never touches the VM memory',()=>{
  const slot=makeSlot(), control=new Int32Array(slot,0,4);
  const memory=()=>{throw Error('unexpected memory access')};
  const run=blendImport(memory,slot);
  assert.equal(run(0,4097,SAMPLE),0);
  assert.equal(run(0,1,77),0);
  assert.deepEqual([...control],[0,0,0,0]);
  Atomics.store(control,3,1);
  assert.equal(run(0,128,MATRIX),0);
  Atomics.store(control,3,2);
  assert.equal(run(0,128,TINT),0);
  assert.equal(run(0,4097,TINT),0);
  Atomics.store(control,3,4);
  assert.equal(run(0,128,SAMPLE_HALF),0);
  Atomics.store(control,3,8);
  assert.equal(run(0,65536,MERGE_TABLE),0);
  Atomics.store(control,3,0);
  Atomics.store(control,0,OFF);
  for(const op of [OVER,EXPAND,SAMPLE,MASK,PACK,MATRIX,TINT,SAMPLE_HALF]){
    assert.equal(run(0,256,op),0);
    assert.equal(blendImport(memory,null)(0,256,op),0);
  }
  assert.deepEqual([...control],[OFF,0,0,0]);
});

import {BlendQueue} from './blend.mjs';
import {REQUEST,DONE} from '../Vetro/web/node/blend.mjs';
test('each optional shader can fail without disabling its siblings',async()=>{
  const optional=[[MATRIX,'matrix',1],[TINT,'tint',2],[SAMPLE_HALF,'sampleHalf',4],[MERGE_TABLE,'mergeTable',8],[LUMA_TABLE,'lumaTable',16]];
  for(const [op,failed,flag] of optional){
    const slot=makeSlot();
    const control=new Int32Array(slot,0,CONTROL/4);
    // Present a waiting worker before the compilation promises settle.
    const count=op===MERGE_TABLE||op===LUMA_TABLE?65536:128;
    control.set([REQUEST,count,op,0]);
    const q=new BlendQueue({
      createShaderModule:({code})=>code,
      async createComputePipelineAsync({compute}){
        if(compute.entryPoint===failed)throw Error('unsupported shader');
        return compute.entryPoint;
      }
    },[slot]);
    try{
      await q.start();
      assert.equal(q.pipelines[OVER],'over');
      for(const [other,name] of optional)assert.equal(q.pipelines[other],other===op?null:name);
      assert.deepEqual([...control],[DONE,count,op,flag]);
      const run=blendImport(()=>{throw Error('disabled operation read guest RAM')},slot);
      assert.equal(run(0,count,op),0);
    }finally{q.close();}
    assert.equal(control[0],OFF);
  }
});

import {Motion} from './motion.mjs';
const directFrame={command:'SwapEnd',w:640,h:1384};
function layerMotion(){
  const m=new Motion();
  m.swap(directFrame);
  return m;
}
function feed(m,...events){
  return m.consume(new Float64Array(events.flatMap(e=>e.concat(Array(8-e.length).fill(0)))));
}
function track(space,id,layer,key,values,full){
  return [[3,space,id,key,...values],
          [1,space,id,layer,...(full?[160,346,320,692]:[72,81,320,320])]];
}
const launch=[
  ...track(4,21,5,604,[72,81],true),
  ...track(4,22,5,84,[0,0,320,320],true),
  ...track(4,23,5,753,[0.16],true)
];
test('match a full screen scene only in the same address space and swap',()=>{
  const m=layerMotion();
  assert.equal(feed(m,...launch,...track(8,24,6,753,[1],true)),undefined);
  const first=feed(m,...track(4,24,6,753,[1],true));
  assert.equal(first.expanding,true);
  assert.equal(first.backgroundOrigin,0);
  assert.deepEqual(first.origin,[0.5,0.5,1]);
  assert.deepEqual(feed(m,[3,4,24,753,0.93]).values,[0.5,0.5,1,0.93,0.93,1]);
  assert.equal(feed(m,[3,4,24,753,0.93]),undefined);
  assert.equal(feed(m,[2,4,24,6],[3,4,24,753,0.90]),undefined);
  m.swap(directFrame);
  assert.equal(feed(m,[3,4,24,753,0.88]),undefined);
  assert.equal(feed(m,...launch),undefined);
  m.swap({});
  assert.equal(feed(m,...launch,...track(4,24,6,753,[1],true)),undefined);
});
test('motion uses the released window as its source and rejects malformed geometry',()=>{
  const m=layerMotion();
  const scene=[
    ...track(7,11,30,604,[160,280],false),
    ...track(7,12,30,84,[0,0,320,692],false),
    ...track(7,13,30,753,[0.72],false),
    ...track(7,14,40,753,[0.88],true)
  ];
  const first=feed(m,...scene);
  assert.equal(first.expanding,false);
  assert.equal(first.backgroundOrigin,0.88);
  assert.deepEqual(first.origin,[0.5,280/692,0.72]);
  const next=feed(m,[3,7,11,604,80,110],[3,7,12,84,0,0,320,360],[3,7,13,753,0.31]);
  assert.deepEqual(next.origin,first.origin);
  assert.deepEqual(next.values,[0.25,110/692,360/692,0.31,0.88,1]);
  assert.equal(feed(m,[3,7,13,753,100]),undefined);
  assert.equal(feed(m,[3,7,13,753,NaN]),undefined);
  assert.equal(feed(m,[0]).cancel,true);
  assert.equal(feed(m,...scene),undefined);
});
test('the early drag requires two distinct matching layers plus a background',()=>{
  const m=layerMotion(),plane=[4,4,0.65,7,160,301,320,692];
  assert.equal(feed(m,[4,4,0.88,6,160,346,320,692],plane,plane),undefined);
  assert.equal(feed(m,[4,5,0.65,8,160,301,320,692]),undefined);
  assert.deepEqual(feed(m,[4,4,0.65,8,160,301,320,692]).values,[0.5,301/692,1,0.65,0.88,1]);
});
test('a fresh two-plane drag proposes one matching swap before release',()=>{
  const plane=id=>[4,4,.65,id,160,301,320,692];
  for(const [frame,elapsed,match] of [
    [directFrame,750,true],[directFrame,1001,false],
    [{...directFrame,w:641},10,false],[{...directFrame,command:'Panel'},10,false]
  ]){
    const m=layerMotion();
    const drag=feed(m,[4,4,.88,6,160,346,320,692],plane(7),plane(8));
    assert.ok(drag.drag);
    const at=m.drag.at+elapsed;
    assert.deepEqual(m.swap(frame,at),match?[.5,301/692,.65,.88]:undefined);
    assert.equal(m.swap(frame,at+10),undefined);
  }
  const m=layerMotion();
  feed(m,[4,4,.88,6,160,346,320,692],plane(7),plane(7));
  assert.equal(m.swap(directFrame),undefined);
});
test('a swap can interrupt attachment, but a second swap expires the unfinished set',()=>{
  const background=track(4,24,6,753,[1],true);
  for(const [count,gap] of [[1,35],[1,1100],[2,35]]){
    const m=layerMotion();
    m.consume(new Float64Array(launch.flatMap(e=>e.concat(Array(8-e.length).fill(0)))),1);
    for(let i=0;i<count;i++)m.swap(directFrame,gap+i);
    const out=m.consume(new Float64Array(background.flatMap(e=>e.concat(Array(8-e.length).fill(0)))),gap+10);
    assert.equal(!!out,count===1&&gap<350);
  }
});

import {interpolate} from './layers.mjs';
test('velocity interpolation preserves sampled endpoints without overshoot',()=>{
  for(const [a,b] of [[0,1],[0.94,0.72],[0.28,-0.03],[1,1]]){
    let prev=a;
    for(let i=0;i<=100;i++){
      const n=interpolate(a,b,10,-10,0.1,i/100);
      assert.ok(n>=Math.min(a,b)&&n<=Math.max(a,b));
      assert.ok((n-prev)*(b-a)>=0);
      prev=n;
    }
    assert.equal(prev,b);
  }
  assert.equal(interpolate(0,1,1,1,1,0.25),0.25);
  assert.equal(interpolate(0,1,0,0,1,0.5),0.5);
});
test('window corner radius and velocity follow only a matching mask',()=>{
  const m=layerMotion();
  const window=(space,id,l,x)=>[
    ...track(space,id,l,604,[x,280],false),
    ...track(space,id+1,l,84,[0,0,320,692],false),
    ...track(space,id+2,l,753,[0.7],false)
  ];
  const first=feed(m,...window(1,1,1,160),...track(1,4,2,753,[0.88],true));
  assert.equal(first.radius,undefined);
  assert.equal(feed(m,...window(2,5,3,160),...track(2,8,3,166,[32,0],false)),undefined);
  assert.equal(feed(m,...window(1,9,4,159),...track(1,12,4,166,[32,0],false)),undefined);
  const mask=feed(m,[3,1,9,604,160,280]);
  assert.equal(mask.radius,0.1);
  const next=feed(m,[3,1,12,166,64,-16]);
  assert.equal(next.radius,0.2);
  assert.equal(next.velocity[6],-0.05);
  assert.equal(feed(m,[3,1,12,166,200,0]).radius,undefined);
  assert.equal(feed(m,...track(1,13,1,166,[16,8],false)).radius,0.05);
  m.swap({});
  assert.equal(feed(m,[3,1,13,166,8,0]),undefined);
});

test('the background scale only rebases on a live partial swap',()=>{
  const m=layerMotion();
  const scene=[
    ...track(4,11,30,604,[160,280],false),
    ...track(4,12,30,84,[0,0,320,692],false),
    ...track(4,13,30,753,[0.72],false),
    ...track(4,14,40,753,[0.88],true)
  ];
  assert.equal(feed(m,...scene).backgroundOrigin,0.88);
  assert.equal(feed(m,[3,4,14,753,0.93]).backgroundOrigin,0.88);
  m.swap(directFrame);
  assert.equal(feed(m,[3,4,14,753,0.97]).backgroundOrigin,0.93);
  m.swap({});
  assert.equal(feed(m,[3,4,14,753,1]),undefined);
});

import {approach} from './layers.mjs';
test('the drag response moves monotonically to the measured pose',()=>{
  let last=0;
  assert.equal(approach(0),0);
  for(let i=1;i<=200;i++){
    const current=approach(i/200);
    assert.ok(current>last&&current<=1);
    last=current;
  }
  assert.equal(last,1);
  assert.ok(approach(.25)>.5);
  // A longer tail must not slow down the first visible motion.
  for(const ms of [16,100,200,400]){
    assert.ok(Math.abs(approach(ms/1180,10)-approach(ms/950))<.005);
  }
  assert.ok(approach(1000/1180,10)<1);
  assert.equal(approach(1,10),1);
});
test('a live square model and an independent background precede launch modifiers',()=>{
  const joint=(id,x=72)=>[4,4,.16,id,x,81,320,320];
  const bg=[4,4,.88,6,160,346,320,692];
  const m=layerMotion();
  assert.equal(feed(m,joint(5),joint(7)),undefined);
  const start=feed(m,bg);
  assert.ok(start.expanding&&start.model);
  assert.deepEqual(start.values,[.5,.5,1,.88,.88,1]);
  assert.equal(feed(m,bg),undefined);
  const attached=feed(m,...launch,...track(4,24,6,753,[1],true));
  assert.equal(attached.values[3],.88);
  assert.equal(feed(m,[3,4,24,753,.92]),undefined);
  m.swap(directFrame);
  assert.equal(feed(m,bg),undefined);
  for(const rows of [
    [joint(5),joint(5),bg], [joint(5),joint(7,74),bg],
    [joint(5),joint(6),bg], [joint(5),joint(7),[4,3,.88,6,160,346,320,692]],
    [joint(5),joint(7),[4,4,.89,6,160,346,320,692]]
  ])assert.equal(feed(layerMotion(),...rows),undefined);
});
test('a stale, interrupted or collapsing scene cannot begin a launch',()=>{
  const squares=[4,4,.16,5,72,81,320,320,4,4,.16,7,72,81,320,320];
  const bg=[4,4,.88,6,160,346,320,692];
  for(const swap of [true,false]){
    const m=layerMotion();
    m.consume(new Float64Array(squares),5);
    if(swap)m.swap(directFrame,10);
    assert.equal(m.consume(new Float64Array(bg),swap?20:990),undefined);
  }
  const m=layerMotion();
  assert.ok(feed(m,bg,[4,4,.6,5,160,282,320,692],[4,4,.6,7,160,282,320,692]).drag);
  const closing=feed(m,squares.slice(0,8),squares.slice(8),bg);
  assert.ok(closing.release&&!closing.expanding);
  assert.deepEqual(closing.values,[72/320,81/692,320/692,.16,.88,1]);
});
test('a closing model must reuse both drag planes and can bridge one matching swap',()=>{
  const window=(id,s=.6)=>[4,4,s,id,160,282,320,692];
  const icon=(id,space=4)=>[4,space,.16,id,72,81,320,320];
  const drag=[[4,4,.88,6,160,346,320,692],window(5),window(7)];
  for(const rows of [[icon(5),icon(5)],[icon(5),icon(8)],[icon(5),icon(7,3)]]){
    const m=layerMotion();
    assert.ok(feed(m,...drag).drag);
    assert.equal(feed(m,...rows),undefined);
  }
  for(const [id,scale,ok] of [[5,.6,true],[7,.6,true],[30,.6,false],[7,.4,false]]){
    const m=layerMotion();
    feed(m,...drag);
    const end=feed(m,icon(5),icon(7));
    assert.ok(end.release);
    const observed=feed(m,...track(4,11,id,604,[160,282],false),
      ...track(4,12,id,84,[0,0,320,692],false),...track(4,13,id,753,[scale],false),
      ...track(4,14,6,753,[.88],true));
    assert.equal(observed.values[3],ok ? .16 : scale);
    assert.deepEqual(m.swap(directFrame),ok?[.5,282/692,.6,.88]:undefined);
    assert.equal(m.swap(directFrame),undefined);
  }
});
function pairedDrag(){
  const m=layerMotion();
  const window=id=>[4,4,.35533,id,160,250,320,692];
  const icon=id=>[4,4,.1575,id,195.2,280.7,320,320];
  const start=feed(m,[4,4,.88,6,160,346,320,692],window(5),window(7));
  assert.ok(start.drag);
  const release=()=>feed(m,icon(5),icon(7));
  const attach=()=>feed(m,...track(4,11,5,604,[160,250],false),
    ...track(4,12,5,84,[0,0,320,692],false),...track(4,13,5,753,[.35533],false),
    ...track(4,14,6,753,[.88],true));
  return {m,release,attach,source:[.5,250/692,.35533,.88]};
}
test('detaching a closing window never replays the early drag or release',()=>{
  for(const confirmed of [true,false]){
    const {m,release,attach,source}=pairedDrag();
    if(confirmed)assert.ok(release().release);
    attach();
    assert.equal(m.active.win.full,false);
    const last=feed(m,[3,4,14,753,.9976]);
    assert.equal(last.values[4],.9976);
    assert.deepEqual(m.swap(directFrame),confirmed?source:undefined);
    // A delayed detach arrived after a swap in the middle of a close.
    // The old release would send the Home background back to .88.
    assert.equal(feed(m,[2,4,13,5]),undefined);
    assert.equal(feed(m,[3,4,14,753,1]),undefined);
    assert.equal(m.swap(directFrame),undefined);
  }
});
test('a fresh paired release can rebase after an earlier drag swap',()=>{
  const {m,release,source}=pairedDrag();
  assert.deepEqual(m.swap(directFrame),source);
  assert.ok(release().release);
  assert.deepEqual(m.swap(directFrame),source);
  assert.equal(release(),undefined);
  assert.equal(m.swap(directFrame),undefined);
});
import {samePlane} from './layers.mjs';
test('only rebase a drag when the incoming foreground matches, in either surface format',()=>{
  for(const half of [false,true]){
    const Type=half?Float16Array:Uint8Array;
    const frame=partial=>{
      const w=256,h=512;
      const data=new Type((w+4)*h*4);
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const u=(x/w-.5)*(partial?2:1),v=(y/h-(partial ? .375 : .5))*(partial?2:1);
        const inside=Math.max(Math.abs(u),Math.abs(v))<.5;
        const color=inside?[.1,.5+u,.5+v]:[1,0,0];
        data.set(color.map(v=>v*(half?1:255)),(y*(w+4)+x)*4);
      }
      return {command:'SwapEnd',format:half?'rgba16float':'bgra8unorm',
        w,h,stride:(w+4)*4*Type.BYTES_PER_ELEMENT,pixels:data.buffer};
    };
    const full=frame(false),partial=frame(true);
    const origin=[.5,.5,1,0],target=[.5,.375,.5,.88];
    assert.ok(samePlane(full,partial,origin,target));
    assert.ok(samePlane(partial,partial,target,target));
    assert.ok(!samePlane(full,full,origin,target));
    assert.ok(!samePlane(full,partial,origin,[.2,.3,.2,.88]));
    assert.ok(!samePlane(partial,full,target,target));
    assert.ok(!samePlane(partial,{...partial,command:''},target,target));
  }
});
test('a closing window cannot restart from an unverified third release surface',()=>{
  const {m,release,attach,source}=pairedDrag();
  release();
  attach();
  assert.deepEqual(m.swap(directFrame),source);
  feed(m,[3,4,14,753,.94924]);
  assert.deepEqual(m.swap(directFrame),source);
  feed(m,[3,4,14,753,.99133],[3,4,13,753,.15526]);
  assert.equal(m.swap(directFrame),undefined);
  assert.equal(feed(m,[3,4,14,753,.9976]),undefined);
  assert.equal(m.active,null);
  // A new pair can still start a fresh interaction.
  const window=id=>[4,4,.65,id,160,301,320,692];
  assert.ok(feed(m,[4,4,.88,6,160,346,320,692],window(5),window(7)).drag);
});
test('release updates after a proposed swap require a continuing layer',()=>{
  const {m,release,attach,source}=pairedDrag();
  release();
  assert.ok(!attach().continuing);
  assert.deepEqual(m.swap(directFrame),source);
  const late=feed(m,[3,4,14,753,.99133]);
  assert.equal(late.continuing,true);
});

import {MaterialScanner,BAR,SEARCH,SELECTION,MODULE} from './materials.mjs';
import {surface,home} from './glass-fixture.mjs';

test('glass finds the dock and Search in packed RGBA and padded BGRA without mutating pixels',()=>{
  const scanner=new MaterialScanner();
  for(const frame of [home(),home(undefined,'bgra8unorm',26)]){
    const original=frame.pixels.slice(0);
    const plates=scanner.scan(frame);
    assert.deepEqual(plates.map(p=>[p.kind,p.x,p.y,p.w,p.h,p.color]),[
      [BAR,12,736,366,96,0xf2f2f7],[SEARCH,156,688,78,30,0xf2f2f7]]);
    // Circular corner insets round to whole pixels on the guest.
    for(const p of plates)
      assert.ok(Math.abs(2**(-1/p.exponent)-Math.SQRT1_2)*p.h/2<.5);
    assert.deepEqual(new Uint8Array(frame.pixels),new Uint8Array(original));
    assert.deepEqual(scanner.scan({...frame,format:'rgba16float'}),[]);
    assert.deepEqual(scanner.scan({...frame,stride:42}),[]);
    assert.deepEqual(scanner.scan({...frame,pixels:original.slice(0,100)}),[]);
  }
});

test('glass pairs a matching tab selection with its enclosing bar',()=>{
  const scanner=new MaterialScanner();
  for(const [color,selection] of [[0x1c1c1e,0x3a3a3c],[0xf2f2f7,0xd1d1d6]]){
    const {box,frame}=surface(0);
    box(22,760,346,64,color);
    box(26,764,98,56,selection);
    box(130,652,98,56,selection);
    assert.deepEqual(scanner.scan(frame).map(p=>p.kind),[BAR,SELECTION]);
  }
});

test('a matching color, a rectangular footer and an isolated Search shape are insufficient',()=>{
  const scanner=new MaterialScanner();
  const {box,frame}=surface(0x995599);
  box(12,736,366,96,0xf2f2f7,0);
  box(156,688,78,30,0xf2f2f7);
  assert.deepEqual(scanner.scan(frame),[]);
  assert.deepEqual(scanner.scan(surface(0x1c1c1e).frame),[]);
  assert.deepEqual(scanner.scan(surface(0x636366).frame),[]);
});

test('Control Center requires a group of rounded tiles and a dim perimeter',()=>{
  const scanner=new MaterialScanner();
  for(const background of [0x801040,0x101020]){
    const {box,frame}=surface(background);
    for(let i=0;i<4;i++){
      box(36+84*i,300,66,66,0x636366);
      const plates=scanner.scan(frame);
      if(i<3||background===0x801040)assert.deepEqual(plates,[]);
      else assert.deepEqual(plates.map(p=>p.kind),Array(4).fill(MODULE));
    }
  }
});

import {Backdrop} from './backdrop.mjs';
import {PLATTER} from './materials.mjs';
import {withBackdrop} from './glass-fixture.mjs';

test('SwapEnd carries the verified backdrop with its own image and rejects truncated fields',()=>{
  const memory={buffer:new SharedArrayBuffer(112)};
  const wasm={memory,vetro_swap_take:()=>64};
  const header=new Uint32Array(memory.buffer,64,8);
  header.set([0x105,998,45,1,2,8,0,12]);
  const source=new Uint8Array(memory.buffer,96,16);
  source.set([7,6,5,4,0,0,0,0,1,2,3,20,210,90,10,1]);
  const c=readSwap(wasm,new Panel(()=>{}));
  source.fill(0);
  assert.deepEqual([...new Uint8Array(c.backdrop)],[210,90,10,1]);
  assert.equal(c.pixels.byteLength,12);
  header[5]=12;header[7]=16;
  assert.throws(()=>readSwap(wasm,new Panel(()=>{})),/Invalid IOSurface/);
  header.set([0x105,998,45,1,1,8,1,8]);
  assert.throws(()=>readSwap(wasm,new Panel(()=>{})),/Invalid IOSurface/);
});

test('pre-blend colors are confined to matching controls across partial swaps',()=>{
  const scanner=new MaterialScanner(),capture=new Backdrop();
  const f=withBackdrop(home(0x1597f5,'bgra8unorm',26),0x01ff1100);
  const plates=scanner.scan(f);
  const field=capture.update(f,plates);
  assert.ok(capture.fresh>150);
  const i=Math.floor(784/8)*49;
  assert.equal(field[i+8],0,'app icon');
  assert.equal(field[0],0,'outside');
  assert.equal(field[i+17],0x01ff1100);
  const partial={...f,swap:2,surface:2,backdrop:undefined};
  assert.deepEqual(capture.update(partial,plates),field);
  assert.equal(capture.fresh,0);
  const next=withBackdrop(home(0x42c158,'bgra8unorm',26),0x02123456);
  assert.equal(capture.update({...next,swap:3},plates),undefined);
  assert.equal(capture.count,0);
  capture.update(f,plates);
  assert.equal(capture.update({...partial,swap:30},plates),undefined);
  assert.equal(capture.update({...f,backdrop:new ArrayBuffer(16)},plates),undefined);
});

test('a centered or floating glass capsule anywhere requires verified pre-blend samples',()=>{
  const scanner=new MaterialScanner();
  const {frame,box}=surface(0x062654,'bgra8unorm');
  box(17,180,194,44,0x1c1c1e);
  box(12,420,244,64,0x1c1c1e,0);
  assert.deepEqual(scanner.scan(frame),[]);
  assert.deepEqual(scanner.scan(withBackdrop(frame,0x01559999)),[]);
  const confirmed=scanner.scan(withBackdrop(frame,0x02559999));
  assert.deepEqual(confirmed.map(p=>[p.kind,p.x,p.y]),[[PLATTER,17,180]]);
});

test('pre-gesture sampling checks actual dimming, the scene, expiration and clearing',()=>{
  const capture=new Backdrop(),scanner=new MaterialScanner();
  const {box,frame}=surface(0x081020);
  for(let i=0;i<4;i++)box(36+84*i,300,66,66,0x636366);
  const shapes=scanner.scan(frame);
  const prior=surface(0x4080ff,'bgra8unorm',26);
  prior.box(36,300,66,66,0xf80820,0);
  capture.begin(prior.frame,1);
  const field=capture.update(frame,shapes,7000);
  assert.equal(field[41*49+8],0x0304011f);
  assert.ok(capture.count>100);
  assert.equal(capture.fresh,0);
  capture.reset();
  assert.equal(capture.update(frame,shapes),undefined);
  capture.begin(prior.frame,1);
  assert.equal(capture.update(frame,shapes,31000),undefined);
  capture.begin(surface(0xdc4b99).frame);
  assert.equal(capture.update(frame,shapes),undefined);
});

test('Control Center follows the opening gesture only while the scene matches',()=>{
  const capture=new Backdrop(),scanner=new MaterialScanner();
  const prior=surface(0x4080ff,'bgra8unorm',26);
  prior.box(36,300,66,100,0xf80820,0);
  capture.begin(prior.frame,1);
  function present(y,background){
    const {box,frame}=surface(background);
    for(let i=0;i<4;i++)box(36+84*i,y,66,66,0x636366);
    return capture.update(frame,scanner.scan(frame),42);
  }
  assert.ok(present(300,0x081020));
  assert.ok(present(325,0x081020));
  assert.equal(present(325,0x1c0703),undefined);
  assert.equal(present(325,0x081020),undefined);
});

import {MATERIAL} from '../Vetro/web/node/blend.mjs';
import {BACKDROP,GLASS,LENS,TILE,OVERLAY} from './material-pass.mjs';

test('a material command submits before acknowledging the waiting ARM worker',async()=>{
  assert.deepEqual(sizes(MATERIAL,1),{input:4,output:0});
  for(const n of [0,2,NaN])assert.equal(sizes(MATERIAL,n),undefined);
  for(const k of [0,BACKDROP,GLASS,LENS,TILE,OVERLAY,6,0xffffffff]){
    const slot=makeSlot(),control=new Int32Array(slot,0,4);
    control.set([REQUEST,1,MATERIAL,0]);
    new DataView(slot).setUint32(CONTROL,k,true);
    const calls=[];
    const queue=new BlendQueue({},[slot],()=>assert.fail('unexpected blend'),
      id=>calls.push([id,Atomics.load(control,0)]));
    const listening=queue.listen(queue.channels[0]);
    try{
      assert.deepEqual(calls,k>=1&&k<=5?[[k,REQUEST]]:[]);
      assert.equal(Atomics.load(control,0),DONE);
      assert.equal(new DataView(slot).getUint32(CONTROL,true),k);
    }finally{queue.close();await listening;}
  }
});

test('app backdrop needs a matching prior scene and fresh samples inside each control',()=>{
  const scanner=new MaterialScanner(),capture=new Backdrop();
  const base={...surface(0x062654,'bgra8unorm',26).frame,command:'SwapEnd',swap:4,surface:7};
  const {frame,box}=surface(0x062654,'bgra8unorm',26);
  box(17,180,194,44,0x1c1c1e);
  const next={...withBackdrop(frame,0x02542606),swap:5};
  const shapes=scanner.scan(next);
  let destroyed=0;
  capture.begin(base,50,true);
  capture.pending.filtered={destroy(){destroyed++;}};
  const field=capture.update(next,shapes,55);
  const accepts=(f=next,now=55)=>capture.matchesView(f,shapes,field,now);
  assert.equal(accepts(),true);
  assert.equal(accepts({...next,swap:4}),false);
  assert.equal(accepts({...next,swap:11}),false);
  assert.equal(accepts({...next,backdrop:undefined}),false);
  assert.equal(accepts(next,6050),false);
  const changed=new Uint32Array(next.pixels.slice(0));
  changed[4*416+4]^=1;
  assert.equal(accepts({...next,pixels:changed.buffer}),false);
  const bad={...withBackdrop(frame,0x02fe0001),swap:5};
  const changedField=capture.update(bad,shapes,56);
  assert.equal(capture.matchesView(bad,shapes,changedField,57),false);
  capture.reset();
  assert.equal(destroyed,1);
});

test('an overlay prepass loses priority when hidden pixels disagree, and expires',()=>{
  const capture=new Backdrop(),scanner=new MaterialScanner();
  const prior=surface(0x4080ff,'bgra8unorm',26);
  const {box,frame}=surface(0x081020,'bgra8unorm');
  for(let i=0;i<4;i++)box(36+84*i,300,66,66,0x636366);
  const shapes=scanner.scan(frame);
  capture.begin(prior.frame,1);
  let destroyed=0;
  capture.pending.filtered={destroy(){destroyed++;}};
  assert.ok(capture.update(withBackdrop(frame,0x03201008),shapes,100));
  assert.equal(capture.pending.matched,true);
  assert.ok(capture.update({...withBackdrop(frame,0x0300111c),swap:2},shapes,110));
  assert.equal(capture.pending.matched,false);
  capture.update(frame,shapes,30001);
  assert.equal(destroyed,1);
});

test('a redraw inside Control Center excludes its neighborhood for the rest of the pull',()=>{
  const capture=new Backdrop(),scanner=new MaterialScanner();
  const prior=surface(0x4080ff,'bgra8unorm');
  const {box,frame}=surface(0x081020);
  for(let i=0;i<4;i++)box(36+84*i,300,66,66,0x636366);
  const shapes=scanner.scan(frame);
  capture.begin(prior.frame,1);
  capture.pending.filtered={destroy(){}};
  capture.update(frame,shapes,2);
  assert.equal(capture.pending.matched,true);
  box(36,265,54,30,0x001f00,0);
  capture.update(frame,shapes,3);
  assert.equal(capture.pending.matched,false);
  const mask=capture.pending.mask;
  assert.equal(mask[5*8+1],0);
  assert.equal(mask[6*8+2],0);
  assert.equal(mask[5*8+7],255);
  box(36,265,54,30,0x081020,0);
  capture.update(frame,shapes,4);
  assert.deepEqual(capture.pending.mask,mask);
  capture.reset();
});

import {quartzLibrary} from './quartz-library.mjs';
import {glassConstants} from './metal.mjs';

// Minimal ext4 test volume with six directories, 64-bit descriptors,
// and a two-extent library addressed by an index block.
function frameworkDisk(){
  const raw=new Uint8Array(32*1024),view=new DataView(raw.buffer);
  const u16=(p,x)=>view.setUint16(p,x,true),u32=(p,x)=>view.setUint32(p,x,true);
  u32(1024,16);u32(1024+40,16);u16(1024+56,0xef53);u16(1024+88,128);
  u32(1024+96,0xc0);u16(1024+254,64);u32(2048+8,4);
  const inode=i=>4096+128*(i-1);
  function node(i,dir){
    const base=inode(i);
    u16(base,dir?0x4000:0x8000);u32(base+4,dir?1024:1028);u32(base+32,0x80000);
    u16(base+40,0xf30a);u16(base+42,1);u16(base+44,4);
    return base+52;
  }
  for(const [i,name] of ['root','System','Library','Frameworks','QuartzCore.framework','default.metallib'].entries()){
    const entry=node(i+2,true),block=10+i;
    u16(entry+4,1);u32(entry+8,block);
    u32(block*1024,i+3);u16(block*1024+4,1024);raw[block*1024+6]=name.length;
    raw.set(new TextEncoder().encode(name),block*1024+8);
  }
  const index=node(8,false),leaf=16*1024;
  u16(index-6,1);u32(index+4,16);
  u16(leaf,0xf30a);u16(leaf+2,2);u16(leaf+4,2);
  u16(leaf+16,1);u32(leaf+20,17);
  u32(leaf+24,1);u16(leaf+28,1);u32(leaf+32,21);
  raw.fill(42,17*1024,18*1024);raw.set([10,20,30,40],21*1024);
  return {raw,u16,u32,inode,leaf};
}

test('reads the framework through an extent tree without reading unrelated file data',async()=>{
  const {raw}=frameworkDisk();
  const file=await quartzLibrary(new Blob([raw]));
  assert.equal(file.length,1028);
  assert.ok(file.subarray(0,1024).every(n=>n===42));
  assert.deepEqual([...file.subarray(1024)],[10,20,30,40]);
});
test('rejects invalid extent trees, symlinks, directory records and oversized libraries',async()=>{
  for(const mutate of [
    d=>d.u16(1024+56,0),d=>d.u16(10*1024+4,0),d=>d.u16(d.inode(4),0xa000),
    d=>d.u32(d.inode(8)+4,33554433),d=>d.u16(d.leaf+6,1),d=>d.u16(d.leaf+16,32769),
    d=>d.u32(d.leaf+24,2),d=>d.u32(d.leaf+32,32),d=>d.u32(2048+40,0xffffffff)
  ]){
    const disk=frameworkDisk();mutate(disk);
    await assert.rejects(quartzLibrary(new Blob([disk.raw])),/Unsupported QuartzCore/);
  }
});
test('Metal glass constants align the color matrices, booleans and EDR slot',()=>{
  const data=glassConstants(1170,2532),half=new Uint16Array(data.buffer);
  assert.equal(data.byteLength,368);
  for(const base of [80,104,128])for(let i=0;i<12;i++)
    assert.equal(half[base/2+i],i%5===0?0x3c00:0);
  assert.ok(Math.abs(data[0]-1/390)<1e-8);
  assert.equal(data[336/4],0);
  assert.equal(data[352/4],1);
  assert.ok(data.every(Number.isFinite));
});

import './metal-tests.mjs';
