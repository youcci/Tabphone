import {chromium} from 'playwright-core';
import path from 'node:path'; import fs from 'node:fs';
process.umask(0o077);
const [profile,label=profile,chk='checkpoints/Tabphone.tps',first='clock']=process.argv.slice(2);
const file=name=>'perf/'+label+'-'+name;
const browser=await chromium.launch({headless:true,chromiumSandbox:true,channel:"chromium"});
const p=await browser.newPage({viewport:{width:1376,height:882},acceptDownloads:true});
const url=fs.readFileSync('perf/endpoint','utf8').trim()+'/'+profile+'.html';
const files=['Image','rootfs.img','data.img'].map(f=>path.resolve('inputs',f)).concat(path.resolve(chk));
const before=files.map(f=>fs.statSync(f).mtimeMs);
const start=Date.now();
let stop=false,auto=first!=='manual', lastLog=0, was=0,actionAt=0,prior='',i=0;
function log(...v){console.log(((Date.now()-start)/1000).toFixed(3),...v)}
p.on('pageerror',e=>log('error',e.message));
p.on('console',m=>log(m.text().slice(-900)));
p.on('crash',()=>{log('crash');stop=true});
let requests=0;p.on('request',req=>{if(/^https?:/.test(req.url())) requests++;});
async function profileCores(){
 const session=await browser.newBrowserCDPSession();let id=0;
 const rpc=(s,method,params={})=>new Promise((resolve,reject)=>{
  const n=++id;
  function handle({sessionId,message}) {
   if(sessionId!==s)return; const data=JSON.parse(message);
   if(data.id!==n)return;
   session.off('Target.receivedMessageFromTarget',handle); if(data.error)reject(data.error);else resolve(data.result)
  }
  session.on('Target.receivedMessageFromTarget',handle);
  session.send('Target.sendMessageToTarget',{sessionId:s,message:JSON.stringify({id:n,method,params})}).catch(reject)
 });
 const targets=(await session.send('Target.getTargets')).targetInfos.filter(t=>t.type==='worker');
 log('PROFILE',targets.length);
 await Promise.all(targets.map(async(t,i)=>{
   const {sessionId:s}=await session.send('Target.attachToTarget',{targetId:t.targetId,flatten:false});
   await rpc(s,'Profiler.enable');
   await rpc(s,'Profiler.setSamplingInterval',{interval:550});
   await rpc(s,'Profiler.start');
   await new Promise(r=>setTimeout(r,21800));
   const {profile}=await rpc(s,'Profiler.stop');fs.writeFileSync(file(i+'.json'),JSON.stringify(profile));
   await session.send('Target.detachFromTarget',{sessionId:s});log('DONE',i);
 }));
}

async function act(msg){
  const [cmd,a,b]=msg.trim().split(' '); const box=await p.locator('#screen').boundingBox();
  actionAt=Date.now();log('ACTION',msg);
  if(cmd==='quit'){stop=true;return}
  if(cmd==='save'){
    const [download]=await Promise.all([p.waitForEvent('download',{timeout:150000}),p.click('#snapshot')]);
    await download.saveAs(file((a||'save')+'.tps'));await download.delete();
    log('SAVED',a);return;
  }
  if(cmd==='pause')return p.click('#pause');
  if(cmd==='shot')return p.screenshot({path:file((a||'new')+'.png'),fullPage:true});
  if(cmd==='up')return p.click('[data-key="swipe"]');
  if(cmd==='power')return p.click('[data-key="48"]');
  if(cmd==='home')return p.click('[data-key="64"]');
  if(cmd==='drag'){
    const y=box.y+box.height*.72;
    const x=i=>box.x+box.width*(.78-.04*i);
    await p.mouse.move(x(0),y);await p.mouse.down();
    for(let i=1;i<=28;i++){await p.mouse.move(x(i<=14?i:28-i),y);await p.waitForTimeout(17)}
    await p.mouse.up();return;
  }
  if(cmd==='left'||cmd==='right'){
    const x=i=>box.x+box.width*(cmd==='left'?.86-i*.06:.14+i*.06);
    await p.mouse.move(x(0),box.y+.74*box.height);await p.mouse.down();
    for(let i=1;i<=12;i++){await p.mouse.move(x(i),box.y+.74*box.height);await p.waitForTimeout(17)}
    await p.mouse.up();return;
  }
  if(cmd==='clock'||cmd==='tap'){
    await p.mouse.click(box.x+box.width*(cmd==='clock'?.601:+a),box.y+box.height*(cmd==='clock'?.416:+b),{delay:72});return;
  }
}
try{
 await p.goto(url);
 await p.setInputFiles('#picker',files);
 await p.evaluate(()=>{
   // Measure handoff, before guest processing. No execution outside the tab.
   const worker=document.getElementById('worker');
   const listener="addEventListener('message',e=>{if(e.data.type==='input')console.log('HANDOFF', e.data.phase??'button', (performance.timeOrigin+performance.now()-e.data.at).toFixed(2))});\n";
   worker.textContent=btoa(listener+atob(worker.textContent));
   const post=Worker.prototype.postMessage;
   Worker.prototype.postMessage=function(data,...rest){
      if(data.type==='input')data.at=performance.timeOrigin+performance.now();
      return post.call(this,data,...rest);
   };
   const c=document.getElementById('screen');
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
        const format=target.texture.format; console.log('TEXTURE',format,layout.bytesPerRow);
        const half=format==='rgba16float';
        pending={data:half?new Float16Array(data):new Uint8Array(data),width:size[0],
                 height:size[1],pitch:layout.bytesPerRow/(half?2:1),format};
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
    function classify(d){
let dark=0,white=0,red=0,hash=0,n=0;
     for(let y=9;y<d.height;y+=11)for(let x=3;x<d.width;x+=11){
               const i=y*(d.pitch||d.width*4)+x*4;
        const bgra=d.format==='bgra8unorm',scale=d.format==='rgba16float'?255:1;
        const r=d.data[i+(bgra?2:0)]*scale,g=d.data[i+1]*scale,b=d.data[i+(bgra?0:2)]*scale;
       if(r+g+b<95)dark++;if(r+g+b>740)white++;
       if(r>230&&g<90&&b<85)red++;n++;
       hash=(hash*31+r*3+g*5+b*7)|0;
     }
     return {dark:(100*dark/n).toFixed(1),white:(100*white/n).toFixed(1),red:(100*red/n).toFixed(1),hash};
    }
    function record(result,at){window.framesSeen.push({at:Math.round(at+performance.timeOrigin),...result});}
 });
 await p.click('#start');log('START');
 let prevDark=-1,previousHome=false,previousClock=false,sent=false,shown=false;
 while(!stop&&Date.now()-start<7200e3){
  let r=await p.evaluate(()=>{const el=s=>document.getElementById(s);
    return {frames:window.framesSeen.splice(0),stats:['status','format','time','speed','reads','writes'].map(k=>el(k).innerText).join(' ')+' '+JSON.stringify(el('screen').dataset),
     stopped:!el('start').hidden,serial:el('log').innerText.slice(-8000)};});
  if(r.serial!==prior){fs.writeFileSync(file('serial.log'),r.serial);prior=r.serial}
  if(r.stopped){log('STOP',r.serial.slice(-500));break;}
  let capture=false;
  for(const f of r.frames){
    i++;
    const isClock=f.dark>86&&f.dark<99&&f.white>1;
    const isHome=f.dark<4&&f.white>15&&f.red>5;
    const change=Math.abs(f.dark-prevDark)>1.3||previousHome!==isHome||previousClock!==isClock;
    if(change||!shown||f.at-lastLog>=3000){
      log('FRAME',(f.at-start)/1000,i, f.dark,f.white,f.red, actionAt?'Δ'+(f.at-actionAt)/1000:'',r.stats);lastLog=f.at;
    }
    if(!shown||change||f.at-was>12000){capture=true;was=f.at}
    previousHome=isHome;previousClock=isClock;
    prevDark=+f.dark;shown=shown||Date.now();
  }
  if(capture){await p.locator('#screen').screenshot({path:file('frame.png')});if(i===1||prevDark>45)fs.copyFileSync(file('frame.png'),file('p'+i+'.png'))}
  if(capture&&previousHome&&label==='rcrelease')await p.screenshot({path:file(sent?'backhome.png':'resume.png'),fullPage:true});
  if(shown&&auto&&!sent&&Date.now()-shown>=2000){sent=true;await act(first); if(process.env.PROFILE)profileCores().catch(e=>log(e))}
  if(fs.existsSync(file('action'))){
    const command=fs.readFileSync(file('action'),'utf8').trim();fs.renameSync(file('action'),file('last'));
    await act(command).catch(e=>log(e.message))
  }
  if(Date.now()-lastLog>8000){log('STATUS',r.stats);lastLog=Date.now()}
  await p.waitForTimeout(120);
 }
}finally{log('requests',requests,'timestamps stable',files.every((f,i)=>fs.statSync(f).mtimeMs===before[i]));await browser.close()}
