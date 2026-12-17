import {chromium} from 'playwright-core';
import {build} from 'esbuild';
import {readFileSync,statSync} from 'node:fs';
import {createServer} from 'node:http';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const bundle=await build({entryPoints:['worker.mjs'],bundle:true,format:'esm',external:['node:*'],write:false,logLevel:'error'});
const assets=new Map([['/',Buffer.from('<input type=file multiple><canvas id=screen style="width:320px;height:692px"></canvas>')],['/worker.js',bundle.outputFiles[0].contents]]);
const cpu=await build({entryPoints:['vendor/js/web/web-cpu-entry.ts'],bundle:true,format:'esm',write:false,logLevel:'error'});
assets.set('/web-cpu-entry.ts',cpu.outputFiles[0].contents);
const display=await build({entryPoints:['../app/display.mjs'],bundle:true,format:'esm',write:false,logLevel:'error'});
assets.set('/display.js',display.outputFiles[0].contents);
const paths={ikernel:'ikernel',kwbox:'kwbox',probe:'p0probe',unkernel:'android.wasm',vetro:'../Vetro/target/wasm32-unknown-unknown/release/vetro_wasm.wasm',kit:'../virtual-metal/build/device.tar',record:'../virtual-metal/device.igdv',compiler:'../metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm'};
for(const [key,file] of Object.entries(paths))assets.set('/'+key,readFileSync(file));
const server=createServer((req,res)=>{
  res.setHeader('Cross-Origin-Opener-Policy','same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy','require-corp');
  res.setHeader('Content-Type',req.url==='/'?'text/html':req.url.match(/\.(ts|js)$/)?'application/javascript':'application/octet-stream');
  if(!assets.has(req.url))res.writeHead(404);
  res.end(assets.get(req.url));
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const files=['Image','rootfs.img','data.img'].map(f=>resolve('../inputs',f));
const orig=files.map(f=>statSync(f).mtimeMs);
let browser;
try{
 browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
 console.log(browser.version());
 for(const backend of process.argv.slice(2)){
  const page=await browser.newPage();
  page.on('console',m=>console.log(m.text().slice(-1800)));
  page.on('pageerror',console.error);
  await page.goto('http://127.0.0.1:'+server.address().port+'/');
  await page.setInputFiles('input',files);
  const timer=process.env.SYSTEM&&setInterval(async()=>{
    try{
      await page.locator('#screen').screenshot({path:'test-frame.png',timeout:3000});
      const {stockScreen}=await import('../app/metal-home-check.mjs');
      if(await stockScreen(page,'lock'))await page.evaluate(()=>window.worker.postMessage({type:'input',swipe:true}));
      if(await stockScreen(page,'home'))console.log('Full color Home');
    }catch{}
  },6000);
  const status=await page.evaluate(async opts=>{
    const {backend}=opts;
    const binaries={};
    for(const key of [backend,'ikernel','kwbox','kit','record','compiler','probe']){
      binaries[key===backend?'kernel':key]=new Uint8Array(await (await fetch('/'+key)).arrayBuffer());
    }
    const worker=new Worker('/worker.js',{type:'module'});
    const {Display}=await import('/display.js');
    const display=opts.system?new Display(document.querySelector('canvas'),(type,w,h)=>console.log(type,w,h),false):null;
    await display?.ready;
    window.worker=worker;
    return new Promise(resolve=>{
      worker.onmessage=({data})=>{
        const {type,value,time}=data;
        if(type==='frame'){
          display.show(data);
          console.log('frame '+data.w+' '+data.h+' '+data.command+' '+performance.now());
          return;
        }
        if(type==='power'&&!value)setTimeout(()=>worker.postMessage({type:'input',key:48}),1800);
        console.log(type==='tty'?value:JSON.stringify({type,value,time}));
        if(type==='error'||type==='done')resolve(type);
      };
      worker.onerror=e=>resolve(e.message);
      worker.postMessage({...opts,binaries,files:Array.from(document.querySelector('input').files)});
      setTimeout(()=>resolve('timeout'),opts.timeout);
    });
  },{backend,system:process.env.SYSTEM==='1',metal:process.env.METAL!=='0',rounds:Number(process.env.N||1),timeout:Number(process.env.TIMEOUT||90)*1000});
  clearInterval(timer);console.log(backend,status);
  if(status!=='done')process.exitCode=1;
  await page.close();
 }
}finally{
 await browser?.close();
 server.close();
 if(files.some((f,i)=>statSync(f).mtimeMs!==orig[i]))throw Error('Input changed');
}
