import {frame,names} from './analyze.mjs';
import {chromium} from 'playwright-core';
import {build} from 'esbuild';
const {outputFiles:[code]}=await build({entryPoints:['app/display.mjs'],bundle:true,format:'iife',globalName:'PanelTest',write:false});
const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{
 const page=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:1.5});
 page.on('console',m=>console.log(m.text().slice(0,1700)));
 page.on('pageerror',e=>console.log(e));
 await page.route('http://127.0.0.1/**',r=>r.request().url().endsWith('/')?r.fulfill({contentType:'text/html',body:'<style>body{margin:0}canvas{display:block;width:390px;height:844px}</style><canvas></canvas>'}):r.fulfill({body:Buffer.from(frame(r.request().url().split('/').pop()).pixels)}));
 await page.goto('http://127.0.0.1/');
 await page.addScriptTag({content:code.text});
 const ready=await page.evaluate(async()=>{
    window.display=new PanelTest.Display(document.querySelector('canvas'),s=>console.log(s));
    await display.ready;
    return !!display.glass?.pipelines;
 });
 if(!ready)throw Error('Unavailable');
 for(const name of (process.argv[2]?process.argv.slice(2):names.filter(n=>!n.endsWith('center')))){
    const {pixels,...meta}=frame(name);
    console.log(name,await page.evaluate(async ({name,meta})=>{
      const pixels=await (await fetch('/'+name)).arrayBuffer();
      const f={...meta,pixels};
      display.show(f);
      await display.device.queue.onSubmittedWorkDone();
      return {...display.canvas.dataset};
    },{name,meta}));
    await page.locator('canvas').screenshot({path:'lens/mock-'+name.split('-').pop()+'.png'});
 }
}finally{await browser.close();}
