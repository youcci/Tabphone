// Optional Clock round trip for the compact Home Screen used in testing.
// Run against the local launcher's --serve-test URL and a trusted checkpoint.
// No guest screenshots or logs are written. One app session, no external traffic.
import {chromium} from 'playwright-core';
import path from 'node:path';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const [url,folder,saved]=process.argv.slice(2);
assert.ok(/^http:\/\/127\.0\.0\.1:\d+\//.test(url)&&folder&&saved,
  'Usage: node app/measure.mjs LOOPBACK_URL INPUT_DIRECTORY HOME_CHECKPOINT');
const files=['Image','rootfs.img','data.img'].map(name=>path.resolve(folder,name)).concat(path.resolve(saved));
const stamps=()=>files.map(f=>fs.statSync(f).mtimeMs);
const before=stamps();
const browser=await chromium.launch({chromiumSandbox:true,channel:process.env.CHROME?undefined:'chromium',executablePath:process.env.CHROME||undefined});
try{
  const page=await browser.newPage({viewport:{width:1376,height:882}});
  const requests=[];
  page.on('request',req=>{if(/^https?:/.test(req.url()))requests.push(req.url());});
  const handoffs=[];
  page.on('console',msg=>{
    if(msg.text().startsWith('Input handoff')){
      console.log(msg.text());
      handoffs.push(Number(msg.text().split(' ')[3]));
    }
  });
  await page.goto(url);
  await page.setInputFiles('#picker',files);
  await page.evaluate(()=>{
    // This listener times posting to the emulator thread only. No input
    // acknowledgement is treated as an iOS frame.
    const source=document.getElementById('worker');
    const listener="addEventListener('message',e=>{if(e.data.type==='input')console.log('Input handoff',e.data.phase??'swipe',(performance.timeOrigin+performance.now()-e.data.at).toFixed(2),'ms')});\n";
    source.textContent=btoa(listener+atob(source.textContent));
    const post=Worker.prototype.postMessage;
    Worker.prototype.postMessage=function(data,...rest){
      if(data.type==='input')data.at=performance.timeOrigin+performance.now();
      return post.call(this,data,...rest);
    };
    const screen=document.getElementById('screen');
    // Observe the actual frame sent to the active renderer. Never claim
    // a 2D context on a WebGPU canvas. Wait for the GPU queue on that path.
    const proto=CanvasRenderingContext2D.prototype;
    const paint=proto.putImageData;
    proto.putImageData=function(image,...rest){
      paint.call(this,image,...rest);
      if(this.canvas.id==='screen')observe(image,performance.now());
    };
    if(window.GPUQueue){
      const gpu=GPUQueue.prototype;
      const write=gpu.writeTexture,submit=gpu.submit;
      let pending;
      gpu.writeTexture=function(target,data,layout,size){
        write.call(this,target,data,layout,size);
        pending={data:new Uint8Array(data),width:size[0],height:size[1]};
      };
      gpu.submit=function(commands){
        submit.call(this,commands);
        if(!pending)return;
        const frame=pending;
        pending=null;
        const result=classify(frame);
        this.onSubmittedWorkDone().then(()=>record(result,performance.now()));
      };
    }
    function observe(frame,at){record(classify(frame),at);}
    window.framesSeen=[];
    function classify(pixels){
      let dark=0,white=0,red=0,n=0;
      for(let y=9;y<pixels.height;y+=11)for(let x=3;x<pixels.width;x+=11){
        const i=(y*pixels.width+x)*4;
        const r=pixels.data[i],g=pixels.data[i+1],b=pixels.data[i+2];
        if(r+g+b<95)dark++;
        if(r+g+b>740)white++;
        if(r>230&&g<90&&b<85)red++;
        n++;
      }
      return {clock:dark/n>.86&&dark/n<.99&&white/n>.01,
        home:dark/n<.04&&white/n>.15&&red/n>.05};
    }
    function record(result,at){window.framesSeen.push({at,...result});}
    screen.parentElement.addEventListener('pointerdown',()=>{window.tapped=performance.now()});
    document.querySelector('[data-key="swipe"]').addEventListener('click',()=>{window.swiped=performance.now()});
  });
  const wait=async key=>{
    const f=await page.waitForFunction(k=>{
      const start=k==='clock'?window.tapped:window.swiped;
      const frame=window.framesSeen.find(f=>f.at>=start&&f[k]);
      return frame&&{seconds:(frame.at-start)/1000};
    },key,{timeout:240000});
    console.log(key,'frame candidate after', (await f.jsonValue()).seconds.toFixed(3),'s');
  };
  await page.click('#start');
  await page.waitForFunction(()=>window.framesSeen[0]?.home,undefined,{timeout:30000});
  const screen=page.locator('#screen');
  const panel=await screen.evaluate(c=>({...c.dataset}));
  console.log('Display',panel.backend,panel.w,panel.h);
  if(process.env.WEBGPU==='1')assert.equal(panel.backend,'WebGPU');
  assert.equal(panel.w,'640');
  assert.equal(panel.h,'1384');
  await page.waitForTimeout(2000);
  const b=await screen.boundingBox();
  if(process.env.DRAG==='1'){
    // A continuous stroke out and back across the empty strip below the grid.
    const y=b.y+b.height*.72;
    const x=i=>b.x+b.width*(.78-.04*i);
    await page.mouse.move(x(0),y);
    await page.mouse.down();
    for(let i=1;i<=28;i++){
      await page.mouse.move(x(i<=14?i:28-i),y);
      await page.waitForTimeout(17);
    }
    await page.mouse.up();
    await page.waitForTimeout(1800);
    handoffs.sort((a,b)=>a-b);
    const n=handoffs.length;
    assert.ok(n>2,'No motion events received');
    console.log(n,'events, median worker handoff in ms',
      (handoffs[Math.floor((n-1)/2)]+handoffs[Math.floor(n/2)])/2);
  }else{
    await page.mouse.click(b.x+.601*b.width,b.y+.416*b.height,{delay:72});
    await wait('clock');
    await page.waitForTimeout(4000);
    await page.click('[data-key="swipe"]');
    await wait('home');
  }
  assert.deepEqual(requests,[url]);
  assert.deepEqual(stamps(),before);
}finally{
  await browser.close();
}
