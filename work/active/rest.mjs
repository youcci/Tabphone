// Optional Clock round trip for the compact Home Screen used in testing.
// Run against the local launcher's --serve-test URL and a trusted checkpoint.
// No guest screenshots or logs are written. One app session, no external traffic.
import {chromium} from 'playwright-core';
import path from 'node:path';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import http from 'node:http';
const [name,cycles="1"]=process.argv.slice(2);
const folder='inputs',saved=process.env.CHK||'checkpoints/jit-settled.tps';
assert.match(name,/^[a-z0-9-]+$/);
const html=fs.readFileSync('perf/'+name+'.html');
const server=http.createServer((req,res)=>{
 if(req.url!=='/'){res.writeHead(404);res.end();return}
 res.writeHead(200,{'Content-Type':'text/html','Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Cache-Control':'no-store'});
 res.end(html);server.close();
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
server.unref();
const url='http://127.0.0.1:'+server.address().port+'/';
process.env.DIRECT=process.env.WEBGPU='1';
assert.ok(/^http:\/\/127\.0\.0\.1:\d+\//.test(url)&&folder&&saved,
  'Usage: node app/measure.mjs LOOPBACK_URL INPUT_DIRECTORY HOME_CHECKPOINT');
const files=['Image','rootfs.img','data.img'].map(name=>path.resolve(folder,name)).concat(path.resolve(saved));
const stamps=()=>files.map(f=>fs.statSync(f).mtimeMs);
const before=stamps();
const browser=await chromium.launch({chromiumSandbox:true,channel:process.env.CHROME?undefined:'chromium',executablePath:process.env.CHROME||undefined});
try{
  const page=await browser.newPage({acceptDownloads:true,viewport:{width:1376,height:882}});
  const requests=[];
  page.on('pageerror',e=>console.log('Page error',e.message));
  page.on('console',m=>{if(/^(?:SURF |MET |JIT |TRACE |MOTION |DRAW |error )/.test(m.text()))console.log(m.text())});
  page.on('request',req=>{if(/^https?:/.test(req.url()))requests.push(req.url());});
  const handoffs=[];
  page.on('console',msg=>{
    if(msg.text().startsWith('Input handoff')){
      console.log(msg.text());
      handoffs.push(Number(msg.text().split(' ')[3]));
    }
  });
  await page.goto(url);
  const seen=new Set();
  page.on('console',e=>{
    const row=e.text().split(' ');
    if(row[0]!=='DRAW'||seen.has(row[2]))return;
    if(row[2]==='expand'&&row[6]>.93||row[2]==='collapse'&&row[6]>.73)return;
    seen.add(row[2]);
    page.screenshot({path:'milestone/'+name+'-'+row[2]+'.png'}).catch(()=>{});
  });
  await page.setInputFiles('#picker',files);
  await page.evaluate(()=>{
    // This listener times posting to the emulator thread only. No input
    // acknowledgement is treated as an iOS frame.
    const source=document.getElementById('worker');
    const listener="addEventListener('message',e=>{if(e.data.type==='input')console.log('Input handoff',e.data.phase??'swipe',(performance.timeOrigin+performance.now()-e.data.at).toFixed(2),'ms')});\n";
    const timer=`
      const forward=self.postMessage.bind(self);
      self.postMessage=(d,...rest)=>{
        if(d?.command==='SwapEnd')d.sentAt=performance.timeOrigin+performance.now();
        forward(d,...rest);
      };
    `;
    source.textContent=btoa(timer+listener+atob(source.textContent));
    const stamps=new WeakMap();
    window.delivery=[];
    window.directWrites=0;
    // Register before the app sets onmessage. Associate timestamps by
    // transferred buffer identity so overlapping swaps cannot be mixed up.
    window.Worker=class extends Worker{
      constructor(...args){
        super(...args);
        this.addEventListener('message',({data})=>{
          if(data.type==='motion') console.log('MOTION',Math.round(performance.now()),data.cancel?'cancel':data.expanding?'expand':'collapse',...(data.values||[]));
          if(data.type==='end')console.log('error '+data.error);
          if(data.type==='metrics'){window.timing=data; if(!window.lastMetric||performance.now()-window.lastMetric>3000){
            console.log('MET',Math.round(performance.now()),data.seconds.toFixed(3),data.mips,data.steps,data.read);window.lastMetric=performance.now()}}
          if(data.command==='SwapEnd')stamps.set(data.pixels,data.sentAt);
        });
      }
    };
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
      const buffer=gpu.writeBuffer;
      let layer;
      const bufferCheck=new OffscreenCanvas(100,216).getContext('2d',{willReadFrequently:true});
      const sample=()=>{
        bufferCheck.drawImage(screen,0,0,100,216);
        let h=0;
        for(const x of bufferCheck.getImageData(0,0,100,216).data)h=Math.imul(h^x,0x01000193);
        return h;
      };
      gpu.writeBuffer=function(target,offset,data,...rest){
        if(target.label==='Layer geometry')layer=[screen.dataset.transition,...data];
        return buffer.call(this,target,offset,data,...rest);
      };
      let pending;
      gpu.writeTexture=function(target,data,layout,size){
        write.call(this,target,data,layout,size);
        const format=target.texture.format;
        const half=format==='rgba16float';
        if(half||format==='bgra8unorm')window.directWrites++;
        pending={sent:stamps.get(data),data:half?new Float16Array(data):new Uint8Array(data),width:size[0],
                 height:size[1],pitch:layout.bytesPerRow/(half?2:1),format};
      };
      gpu.submit=function(commands){
        submit.call(this,commands);
        if(layer){
          const obs=[...layer,sample()];
          layer=null;
          this.onSubmittedWorkDone().then(()=>console.log('DRAW',performance.now().toFixed(2),...obs));
        }
        if(!pending)return;
        const frame=pending;
        pending=null;
        const result=classify(frame);
        const sent=frame.sent;
        this.onSubmittedWorkDone().then(()=>{
          const at=performance.now();
          if(sent)window.delivery.push(performance.timeOrigin+at-sent);
          record(result,at);
        });
      };
    }
    function observe(frame,at){record(classify(frame),at);}
    window.framesSeen=[];
    function classify(pixels){
      let dark=0,white=0,red=0,n=0;
      for(let y=9;y<pixels.height;y+=11)for(let x=3;x<pixels.width;x+=11){
        const i=y*(pixels.pitch||pixels.width*4)+x*4;
        const bgra=pixels.format==='bgra8unorm',scale=pixels.format==='rgba16float'?255:1;
        const r=pixels.data[i+(bgra?2:0)]*scale,g=pixels.data[i+1]*scale,b=pixels.data[i+(bgra?0:2)]*scale;
        if(r+g+b<95)dark++;
        if(r+g+b>740)white++;
        if(r>230&&g<90&&b<85)red++;
        n++;
      }
      return {clock:dark/n>.86&&dark/n<.99&&white/n>.01,
        home:dark/n<.04&&white/n>.15&&red/n>.05};
    }
    function record(result,at){window.framesSeen.push({at,...result});console.log('SURF',Math.round(at),window.timing?.seconds?.toFixed(3),Math.round(at-Math.max(window.tapped||0,window.swiped||0)),result.clock?'clock':result.home?'home':'other');}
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
  for(let i=0;i<Number(process.env.WAIT||12);i++){
    await page.waitForTimeout(12000);
    const rows=await page.locator('#log').textContent();
    const names=rows.split('\n').filter(l=>/^\s*\d+\s+-?\d+\s+\S+\s+\d+:\d+:\d+\s+\w+/.test(l)).slice(-9);
    const [frame,timing]=await page.evaluate(()=>[window.framesSeen.at(-1),window.timing]);
    console.log('IDLE',i,frame.home, timing.seconds.toFixed(2),timing.mips,names.map(l=>l.trim().split(/\s+/).slice(-2).join(' ')).join(', '));
    if(!frame.home) {
      await page.waitForTimeout(4500);
      if(!await page.evaluate(()=>window.framesSeen.at(-1).home))throw Error('Home no longer visible');
    }
    if(timing.mips<230&&i>=4)break;
  }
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
    for(let i=0;i<Number(cycles);i++){
    const taskLines=async()=>{
      const rows=await page.locator('#log').textContent();
      const names=rows.split('\n').filter(l=>/^\s*\d+\s+-?\d+\s+\S+\s+\d+:\d+:\d+\s+\w+/.test(l)).slice(-9);
      console.log('BUSY',names.map(l=>l.trim().split(/\s+/).slice(-2).join(' ')).join(', '));
    };
    await taskLines();
    console.log("Launch",i+1,await page.evaluate(()=>[performance.now(),window.timing.seconds]));
    await page.mouse.click(b.x+.601*b.width,b.y+.416*b.height,{delay:72});
    await wait('clock');
    if(process.env.VIS)await page.screenshot({path:'milestone/'+name+'-clock.png'});
    await page.waitForTimeout(4000);
    await page.click('[data-key="swipe"]');
    await wait('home');
    if(process.env.VIS)await page.screenshot({path:'milestone/'+name+'-home.png'});
    await taskLines();
    if(i+1<Number(cycles))await page.waitForTimeout(Number(process.env.GAP||3000));
    }
    const info=await screen.evaluate(c=>({...c.dataset}));
    console.log('Final display and GPU commands',info);
    const times=await page.evaluate(()=>window.delivery.sort((a,b)=>a-b));
    if(times.length){
      const percentile=p=>times[Math.ceil(p*times.length)-1].toFixed(2);
      console.log(times.length,'SwapEnd frames, worker post through GPU completion in ms, median',
                  percentile(0.5),'p95',percentile(0.95));
    }
    if(process.env.DIRECT==='1'){
      assert.ok(times.length>=2,'Expected direct frame delivery');
      assert.equal(times.length,await page.evaluate(()=>window.directWrites),'Missing timestamp for a native swap');
      assert.equal(info.backend,'WebGPU');
      assert.ok(+info.swap>0 && +info.surface>0,'Expected a live SwapEnd');
      assert.ok(+info.blends>0,'Expected vImage source-over on WebGPU');
      assert.ok(+info.expansions>0,'Expected vImage half expansion on WebGPU');
      assert.ok(+info.processedPixels>0);
      if(process.env.RENDER==='1'){
        for(const key of ['resamples','masks','packs'])assert.ok(+info[key]>0,'Missing GPU '+key);
        const stats=(await page.locator('#log').textContent()).split('\n').filter(l=>l.startsWith('[render] '));
        assert.ok(stats.length,'Missing rendering counters');
        console.log('Last worker sample',stats.at(-1));
      }
    }
    const taskLines=async()=>{};
    if(process.env.SAVE==='1'){
      const fname='checkpoints/'+name+'.tps';
      assert.ok(!fs.existsSync(fname));
      await page.waitForTimeout(Number(process.env.DELAY||4500));
      await taskLines();
      await page.evaluate(()=>{
        const original=URL.createObjectURL;
        URL.createObjectURL=blob=>{
          if(blob.size>100*1024*1024)window.checkpoint=blob;
          return original.call(URL,blob);
        };
      });
      const [d]=await Promise.all([page.waitForEvent('download',{timeout:150000}),page.click('#snapshot')]);
      try{await d.saveAs(fname)}catch(e){
        const size=await page.evaluate(()=>window.checkpoint.size);
        console.log('Retry',size,e.message);
        const temp=fname+'.part';
        const fd=fs.openSync(temp,'wx',0o600);
        try{
          for(let offset=0;offset<size;offset+=4*1024*1024){
            const encoded=await page.evaluate(async offset=>new Uint8Array(await window.checkpoint.slice(offset,offset+4*1024*1024).arrayBuffer()).toBase64(),offset);
            fs.writeFileSync(fd,Buffer.from(encoded,'base64'));
          }
          assert.equal(fs.fstatSync(fd).size,size);
        }finally{fs.closeSync(fd)}
        fs.renameSync(temp,fname);
      }
      fs.chmodSync(fname,0o600);
      console.log('Saved',fname,fs.statSync(fname).size);
    }
  }
  assert.deepEqual(requests,[url]);
  assert.deepEqual(stamps(),before);
}finally{
  await browser.close();
}
