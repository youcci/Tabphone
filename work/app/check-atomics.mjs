// Feed a bare ARM64 atomic loop to the threaded build. The second CPU
// stays parked. The counter page has no preceding ordinary load or store.
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';

const check=async({data:{wasm,core,conflict}})=>{
  try{
    const {exports}=await Emulator.instantiate(wasm);
    const m=new Emulator.Machine(exports,{cpus:2,ramSize:64n<<20n,devices:0});
    const addr=0x40080000n;
    // Each pair of addresses differs by 4 MiB and shares one cache
    // slot. Evict from just the read table, just the write table,
    // then both. Finish with an exclusive update through the second way.
    const words=new Uint32Array(conflict?[
      0xd2a80203, // movz x3,#0x4010,lsl #16
      0xd2a80a05, // movz x5,#0x4050,lsl #16
      0xd2800021, // movz x1,#1
      0xd2a00044, // movz x4,#2,lsl #16
      0x91400466, // add x6,x3,#4096
      0x914004a7, // add x7,x5,#4096
      0x91400868, // add x8,x3,#8192
      0x914008a9, // add x9,x5,#8192
      0x91400c6a, // add x10,x3,#12288
      0x91400cab, // add x11,x5,#12288
      0xf8210062, // ldadd x1,x2,[x3]
      0xf94000ac, // ldr x12,[x5]
      0xf82100c2, // ldadd x1,x2,[x6]
      0xf90000e1, // str x1,[x7]
      0xf8210102, // ldadd x1,x2,[x8]
      0xf8210122, // ldadd x1,x2,[x9]
      0xc85f7d4d, // ldxr x13,[x10]
      0x910005ad, // add x13,x13,#1
      0xc8027d4d, // stxr w2,x13,[x10]
      0xf9000161, // str x1,[x11]
      0xf1000484, // subs x4,x4,#1
      0x54fffea1, // b.ne #-44
      0x14000000  // b .
    ]:[
      0xd2a80203, // movz x3,#0x4010,lsl #16
      0xd2800021, // movz x1,#1
      0xd2a00084, // movz x4,#4,lsl #16
      0xf8210062, // ldadd x1,x2,[x3]
      0xf1000484, // subs x4,x4,#1
      0x54ffffc1, // b.ne #-8
      0x14000000  // b .
    ]);
    if(!m.loadRaw(addr,new Uint8Array(words.buffer),addr))throw Error('loadRaw');
    m.setJit(8,1);
    const workerUrl=URL.createObjectURL(new Blob([core],{type:'text/javascript'}));
    await m.startParallel({jit:{threshold:8,batch:1},workerUrl});
    const t=performance.now();
    const result=m.run(conflict?4_000_000:2_000_000);
    const elapsed=performance.now()-t;
    const stats=m.jitStats();
    await m.stopParallel();
    const steps=Number(m.parallelSteps);
    const values=[];
    for(const base of [0x40100000n,0x40500000n]){
      for(let j=0n;j<4n;j++){
        const bytes=m.readPhys(base+j*4096n,8);
        values.push(Number(new DataView(bytes.buffer,bytes.byteOffset).getBigUint64(0,true)));
      }
    }
    postMessage({result,elapsed,steps,values,jit:stats?.jitSteps,loads:stats?.hostLds,stores:stats?.hostSts});
  }catch(e){postMessage({error:String(e)})}
};

const {outputFiles:[code]}=await build({entryPoints:[fileURLToPath(new URL('../Vetro/web/node/vetro.mjs',import.meta.url))],
  bundle:true,format:'iife',globalName:'Emulator',external:['node:*'],write:false,define:{'import.meta.url':'self.location.href'}});
const browser=await chromium.launch({chromiumSandbox:true,channel:process.env.CHROME?undefined:'chromium',executablePath:process.env.CHROME||undefined});
try{
  assert.ok(process.argv[2],'Pass a localhost URL from the launcher with --serve-test');
  for(const site of process.argv.slice(2)){
    assert.match(site,/^http:\/\/127\.0\.0\.1:\d+\//);
    const page=await browser.newPage();
    await page.goto(site);
    for(const conflict of [false,true]){
      const data=await page.evaluate(({source,conflict})=>new Promise((resolve,reject)=>{
        const worker=new Worker(URL.createObjectURL(new Blob([source],{type:'text/javascript'})));
        worker.onmessage=e=>{worker.terminate();resolve(e.data)};
        worker.onerror=e=>reject(Error(e.message));
        const read=id=>Uint8Array.fromBase64(document.getElementById(id).textContent);
        worker.postMessage({conflict,core:read('core'),wasm:read('threads')});
        setTimeout(()=>reject(Error('Atomic test timed out')),30000);
      }),{conflict,source:code.text+'\nself.onmessage='+check.toString()});
      console.log(conflict?'Threaded conflicting atomics':'Threaded LDADD test',data);
      assert.equal(data.error,undefined);
      assert.equal(data.result,'Budget');
      const n=131072;
      assert.deepEqual(data.values,conflict?[n,n,n,n,0,1,n,1]:[2*n,0,0,0,0,0,0,0]);
      const budget=conflict?2_000_000:1_000_000;
      assert.ok(data.steps>=budget&&data.steps<budget+1000,'Parked core counted as work');
      if(!process.env.BASELINE){
        assert.ok(data.jit>budget*.95,'Atomic loop fell back to the interpreter');
        assert.ok(data.loads+data.stores<100,'Cached atomic loop kept calling the host');
      }
    }
    await page.close();
  }
}finally{await browser.close();}
