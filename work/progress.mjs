import {chromium} from 'playwright-core';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import fs from 'node:fs';
const browser=await chromium.launch();
const p=await browser.newPage({viewport:{width:1380,height:910}});
p.on('pageerror',console.error);
p.on('crash',()=>console.error('Chromium crashed'));
p.on('console',e=>process.stdout.write(e.text()+'\n'));
p.on('request',r=>console.log('URL',r.url().slice(0,100)));
await p.goto(pathToFileURL(path.resolve('Tabphone.html')).href+'#boot');
await p.evaluate(()=>{
 vm.onmessage=({data})=>{
 if(data.type==='log') console.log(data.text);
 else if(data.type!=='metrics') console.log(JSON.stringify({...data,pixels:undefined}));
 if(data.type==='metrics'&&data.seconds>(window.last||0)+1){window.last=data.seconds;console.log(JSON.stringify(data));}
 if(data.type==='end') document.title='ended';
 if(data.type==='frame') {
   let c=document.querySelector('canvas')||document.body.appendChild(document.createElement('canvas'));
   c.width=data.w;c.height=data.h;
   c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(data.pixels),data.w,data.h),0,0);
   document.title='frame'+data.seq;
 }
 };
});
await p.setInputFiles('#picker',['Image','rootfs.img','data.img'].map(f=>path.resolve('inputs',f)));
let old='';
for(let step=0;step<1800;step++){
  await p.waitForTimeout(1000);
  const title=await p.title();
  if (title==='ended'||fs.existsSync('halt-progress'))break;
  if (title.startsWith('frame')&&title!==old) {
    old=title;
    await p.locator('canvas').screenshot({path:'latest.png',timeout:3000}).catch(()=>{});
    if(!fs.existsSync('first.png')&&fs.existsSync('latest.png'))fs.copyFileSync('latest.png','first.png');
  }
}
await browser.close();
