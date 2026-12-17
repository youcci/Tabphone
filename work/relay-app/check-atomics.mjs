// Feed a bare ARM64 atomic loop to the threaded build. The second CPU
// stays parked. The counter page has no preceding ordinary load or store.
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';

const check=async({data:{wasm,core}})=>{
  try{
    const {exports}=await Emulator.instantiate(wasm);
    const m=new Emulator.Machine(exports,{cpus:2,ramSize:64n<<20n,devices:0});
    const addr=0x40080000n;
    const words=new Uint32Array([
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
    const result=m.run(2_000_000);
    const elapsed=performance.now()-t;
    const stats=m.jitStats();
    await m.stopParallel();
    const steps=Number(m.parallelSteps);
    const bytes=m.readPhys(0x40100000n,8);
    postMessage({result,elapsed,steps,value:Number(new DataView(bytes.buffer).getBigUint64(0,true)),jit:stats?.jitSteps});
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
    const data=await page.evaluate(source=>new Promise((resolve,reject)=>{
      const worker=new Worker(URL.createObjectURL(new Blob([source],{type:'text/javascript'})));
      worker.onmessage=e=>{worker.terminate();resolve(e.data)};
      worker.onerror=e=>reject(Error(e.message));
      const read=id=>Uint8Array.fromBase64(document.getElementById(id).textContent);
      worker.postMessage({core:read('core'),wasm:read('threads')});
      setTimeout(()=>reject(Error('Atomic test timed out')),30000);
    }),code.text+'\nself.onmessage='+check.toString());
    console.log('Threaded LDADD test',data);
    assert.equal(data.error,undefined);
    assert.equal(data.result,'Budget');
    assert.equal(data.value,262144);
    assert.ok(data.steps>=1_000_000&&data.steps<1_001_000,'Parked core counted as work');
    if(!process.env.BASELINE)assert.ok(data.jit>950000,'Atomic loop fell back to the interpreter');
    await page.close();
  }
}finally{await browser.close();}
