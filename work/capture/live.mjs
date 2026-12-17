import {chromium} from 'playwright-core';
import path from 'node:path';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import {createInterface} from 'node:readline';
import assert from 'node:assert/strict';
process.umask(0o077);
const [tag,save,mode]=process.argv.slice(2);
const start=Date.now();
const log=(...a)=>console.log(Math.round((Date.now()-start)/1000),...a);
const launcher=spawn('./Open Tabphone.command',['--serve-test'],{stdio:['ignore','pipe','inherit']});
const lines=createInterface({input:launcher.stdout});
const {value:url}=await lines[Symbol.asyncIterator]().next();
assert.match(url,/^http:\/\/127\.0\.0\.1:[0-9]+\/[\w-]+\/Tabphone\.html$/);
const browser=await chromium.launch({headless:true,channel:'chromium',chromiumSandbox:true});
const originals=['inputs/Image','inputs/rootfs.img','inputs/data.img'].map(f=>path.resolve(f));
const stamps=()=>originals.map(x=>fs.statSync(x).mtimeMs);
const before=stamps(),requests=[];
const page=await browser.newPage({viewport:{width:1380,height:884},deviceScaleFactor:2});
page.on('pageerror',err=>log('page error',err.message));
page.on('request',req=>{if(/^https?:/.test(req.url()))requests.push(req.url());});
await page.goto(url);
assert.ok(await page.evaluate(()=>crossOriginIsolated));
await page.evaluate(()=>{
  window.Worker=class extends Worker{
    constructor(...args){super(...args);
      this.addEventListener('message',({data})=>{
        if(data.type==='frame' && data.pixels){
          const {format,stride,w,h,pixels,command}=data;
          window.guestFrame={format,stride,w,h,command,pixels};
          const tags=[0,0,0,0,0,0],max=[0,0,0,0,0,0],min=[0,255,255,255,255,255];
          if(data.backdrop){
            const f=new Uint8Array(data.backdrop);
            for(let i=3;i<f.length;i+=4)if(f[i]){
              tags[f[i]]++;
              const avg=Math.round((f[i-1]+f[i-2]+f[i-3])/3);
              max[f[i]]=Math.max(max[f[i]],avg);min[f[i]]=Math.min(min[f[i]],avg);
            }
          }
          queueMicrotask(()=>console.log('DRAWS '+[data.swap||'-',data.surface||'-',document.querySelector('#screen').dataset.glass||'-',document.querySelector('#screen').dataset.backdrop||'-'].join('/')+' '+tags.slice(1).map((n,i)=>n?n+'('+min[i+1]+'-'+max[i+1]+')':'-').join(' ')));
        }
      });
    }
  }
});
await page.setInputFiles('#picker',save&&save!=='-'?[...originals,path.resolve(save)]:originals);
if(!save||save==='-')await page.locator('#compact').setChecked(mode==='compact');
else await page.waitForFunction(()=>document.querySelector('#start span').textContent==='Resume');
await page.click('#start');
  await page.waitForTimeout(7000);
  log(await page.innerText('#status'),await page.innerText('#hint'),(await page.innerText('#log')).slice(-290));
  if(await page.isVisible('#start')){await browser.close();throw Error('Boot failed');}
const screen=page.locator('#screen');


const stats=new Map();
page.on('console',m=>{
  const text=m.text();
  if(text.startsWith('PROBE ')){
    const packet=JSON.parse(text.slice(6));
    for(let i=0;i<packet.length;i+=9){
      let key=packet.slice(i,i+4).join(',');
      const totals=stats.get(key)||[0,0,0,0];
      for(let j=0;j<4;j++)totals[j]+=packet[i+4+j];
      stats.set(key,totals);
    }
  }else if(text.startsWith('DRAWS '))console.log(text);
});
async function shot(name){
  log(name,'k,w,h,pitch => calls,pixels,gray,opaque');
  console.log([...stats].sort((a,b)=>b[1][1]-a[1][1]).slice(0,20).map(([k,v])=>k+' => '+v.join(',')).join('\n'));
  stats.clear();
  log('display',await page.innerText('#format'),await screen.evaluate(c=>JSON.stringify({...c.dataset})));
  await screen.screenshot({path:'capture/'+tag+'-'+name+'.png'});
}
try{
  await screen.waitFor({state:'visible',timeout:65000});
  await page.waitForTimeout(3600);
  log('display',await page.innerText('#format'));

  await shot('home');
  const b=await screen.boundingBox();
  async function drag(from,to,ms){
    await page.mouse.move(b.x+b.width*.862,b.y+b.height*from);
    await page.mouse.down();
    for(let i=1;i<=16;i++){
      await page.mouse.move(b.x+b.width*.862,b.y+b.height*(from+(to-from)*i/16));
      await page.waitForTimeout(ms/16);
    }
    await page.mouse.up();
  }
  if(mode==='clock'||mode==='settings'){
    await page.mouse.click(b.x+.61*b.width,b.y+(mode==='clock'?.46:.755)*b.height,{delay:70});
    await page.waitForTimeout(mode==='clock'?15600:38000);
    await shot('app');
    await drag(.005,.65,680);
  }else if(mode==='swipe'){
    const yy=b.y+.32*b.height;
    await page.mouse.move(b.x+.95*b.width,yy);
    await page.mouse.down();
    for(let j=1;j<=16;j++){
      await page.mouse.move(b.x+(.95-.926*j/16)*b.width,yy);
      await page.waitForTimeout(1250/16);
    }
    await page.mouse.up();
  }
  else await drag(.005,.65,680);
  await page.waitForTimeout(14000);
  await shot('center');
  await page.waitForTimeout(15000);
  await shot('settled');
}finally{await browser.close();}
assert.deepEqual(before,stamps());
assert.deepEqual(requests,[url]);
log('closed, unchanged disks, one local request');
