import {chromium} from 'playwright-core';
import path from 'node:path';
import fs from 'node:fs';
const files=['inputs/Image','inputs/rootfs.img','inputs/data.img','vgpu/build/device.tar','vgpu/build/device.igdv'].map(f=>path.resolve(f));
const stamps=()=>files.slice(0,3).map(f=>fs.statSync(f).mtimeMs);
const start=Date.now(),before=stamps();
const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{
 const page=await browser.newPage();
 page.on('pageerror',err=>console.log('error',err.message));
 page.on('console',m=>{if(m.text().startsWith('probe:'))console.log(Math.round((Date.now()-start)/1000),m.text().slice(6,3000));});
 await page.goto(new URL('../Tabphone.html',import.meta.url).href);
 await page.evaluate(()=>{document.querySelector('#picker').onchange=null;});
 await page.setInputFiles('#picker',files);
 const status=await page.evaluate(async()=>{
    const bytes=id=>Uint8Array.fromBase64(document.getElementById(id).textContent);
    const inputs=[...document.getElementById('picker').files];
    const vm=new Worker(URL.createObjectURL(new Blob([bytes('worker')],{type:'text/javascript'})));
    const record=new Uint8Array(await inputs.pop().arrayBuffer());
    const archive=new Uint8Array(await inputs.pop().arrayBuffer());
    const wasm=bytes('wasm');
    return await new Promise(resolve=>{
      vm.onerror=e=>resolve(e.message);
      vm.onmessage=({data})=>{
        if(data.type==='log')console.log('probe:'+data.text);
        if(data.type==='phase')console.log('probe:'+data.label);
        if(data.type==='end')resolve(data.error||'done');
      };
      setTimeout(()=>resolve('timeout'),75000);
      vm.postMessage({type:'start',mode:'metal',wasm,archive,record,compiler:bytes("metal-wasm"),files:inputs,cpus:1},[wasm.buffer,archive.buffer]);
    });
 });
 console.log('probe result',status,'unchanged',JSON.stringify(before)===JSON.stringify(stamps()));
}finally{await browser.close();}
