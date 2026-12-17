import assert from "node:assert/strict";
import {chromium} from 'playwright-core';
import path from 'node:path';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import http from 'node:http';
const [name]=process.argv.slice(2);

assert.match(name,/^[a-z0-9-]+$/);
const html=fs.readFileSync('stretch/'+name+'.html');
const server=http.createServer((req,res)=>{
 if(req.url!=='/'){res.writeHead(404);res.end();return}
 res.writeHead(200,{'Content-Type':'text/html','Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Cache-Control':'no-store'});
 res.end(html);server.close();
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
server.unref();
const site='http://127.0.0.1:'+server.address().port+'/';


const N='rhythm/'+name;
process.umask(0o077);
const file=name=>N+'-'+name;
const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
const page=await browser.newPage({viewport:process.env.SHOW?null:{width:1376,height:882},acceptDownloads:true});
const original=['Image','rootfs.img','data.img'].map(name=>path.resolve(process.env.DISK_DIR||'inputs',name));
const before=original.map(f=>fs.statSync(f).mtimeMs);
page.on('pageerror',e=>console.error('page error',e.message));
page.on('console',e=>console.log(e.text().slice(-800)));
page.on('crash',()=>console.error('crash'));
let requests=0;
page.on('request',req=>{if(/^https?:/.test(req.url())) requests++;});
async function save(name){
  const download=page.waitForEvent('download',{timeout:125000});
  await page.click('#snapshot');
  const d=await download;
  await d.saveAs(file(name+'.tps'));
  await d.delete();
  console.log(new Date(),'Saved',file(name+'.tps'),fs.statSync(file(name+'.tps')).size);
}
try {
  await page.goto(site);
  await page.setInputFiles('#picker',process.env.RESUME?[...original,path.resolve(process.env.RESUME)]:original);
  if(!process.env.RESUME)await page.check('#compact');
  await page.click('#start');
  console.log(new Date(),await page.title());
  let last=0,n=0,stamp=0;
  let screenshot=0;let previous='',watch=Date.now();
  for(let i=0;i<930&&!page.isClosed();i++){
    if(page.url()!==site)break;
    const r=await page.evaluate(()=>{
      const val=id=>document.getElementById(id).innerText;
      const c=document.getElementById('screen');
      return {metrics:['status','time','speed','reads','writes','format'].map(val).join(' · '),
        lines:val('log').slice(-65000),stopped:!document.getElementById('start').hidden,
        frame:c.hidden?0:1+Number(c.dataset.swap||0)};
    });
    if(r.lines!==previous){fs.writeFileSync(file('serial.log'),r.lines);previous=r.lines;}
    if(Date.now()>stamp||r.stopped) {
      console.log(new Date().toISOString(),Math.round((Date.now()-watch)/1000),r.metrics,r.frame,requests);
      stamp=Date.now()+10000;
    }
    if(r.frame&&r.frame!==last&&Date.now()>screenshot){screenshot=Date.now()+10000;
      await page.screenshot({path:file('screen.png'),fullPage:true});
      await page.locator('#screen').screenshot({path:file('frame.png')});
      
      last=r.frame;++n;
    }
    if(r.stopped){console.error(r.lines.slice(-500));await page.screenshot({path:file('error.png')});break;}
    if(fs.existsSync(file('action'))){
      const command=fs.readFileSync(file('action'),'utf8').trim();
      fs.renameSync(file('action'),file('last'));
      console.log('action',command);
      const [cmd,a,b]=command.split(' ');
      if(cmd==='quit')break;
      if(cmd==='clock'){
        const b=await page.locator('#screen').boundingBox();
        await page.mouse.click(b.x+.601*b.width,b.y+.416*b.height,{delay:72});
      }
      if(cmd==='detach') {await page.waitForEvent('close',{timeout:0});break;}
      if(cmd==='save')await save(a||'saved').catch(e=>console.log('Download failed',e.message));
      if(cmd==='shot')await page.locator('#screen').screenshot({path:file('shot.png')});
      if(cmd==='home')await page.click('[data-key="64"]');
      if(cmd==='up')await page.click('[data-key="swipe"]');
      if(cmd==='power')await page.click('[data-key="48"]');
      if(cmd==='pause')await page.click('#pause');
      if(cmd==='left'||cmd==='right'){
        const box=await page.locator('#screen').boundingBox();
        const pos=i=>box.x+box.width*(cmd==='left'?.86-i*.06:.14+i*.06);
        await page.mouse.move(pos(0),box.y+.746*box.height);await page.mouse.down();
        for(let i=1;i<=12;i++){await page.mouse.move(pos(i),box.y+.746*box.height);await page.waitForTimeout(145);}
        await page.mouse.up();
      }
      if(cmd==='frame'){
        const frame=await page.evaluate(()=>document.querySelector('#screen').toDataURL());
        fs.writeFileSync(file('display.png'),Buffer.from(frame.split(',')[1],'base64'));
      }
      if(cmd==='tap'||cmd==='swipe'){
        const box=await page.locator('#screen').boundingBox();
        const x=box.x+box.width*(+a), y=box.y+box.height*(+b);
        await page.mouse.move(x,y);await page.mouse.down();
        if(cmd==='swipe')for(let j=1;j<=12;j++){await page.mouse.move(x,y-box.height*.66*j/12);await page.waitForTimeout(140);}
        else await page.waitForTimeout(300);
        await page.mouse.up();
      }
    }
    await page.waitForTimeout(1800);
  }
  console.log('requests',requests,'timestamps stable',original.every((f,i)=>fs.statSync(f).mtimeMs===before[i]));
}finally{await browser.close();}
