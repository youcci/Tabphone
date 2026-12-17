import {chromium} from 'playwright-core';
import {serve} from '../server.mjs';
import {resolve} from 'node:path';
const {server,url}=await serve();
const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
try{
 const page=await browser.newPage();
 const c=await browser.newBrowserCDPSession();
 await page.goto(url);
 await page.setInputFiles('#files',['rootfs.img','data.img'].map(f=>resolve('../inputs',f)));
 await page.click('#start');
 await page.waitForTimeout(10000);
 const sites=(await c.send('Target.getTargets')).targetInfos;
 let workers=sites.filter(w=>w.type==='worker'&&w.url.startsWith(url));
 console.log(sites.map(w=>[w.type,w.url.split('/').at(-1),w.title.startsWith('unkernel')]));
 const pending=new Map();let seq=0;
 c.on('Target.receivedMessageFromTarget',({sessionId,message})=>{
   const data=JSON.parse(message),finish=pending.get(data.id);
   if(finish){pending.delete(data.id);finish(data);}
 });
 const query=async (sessionId,method,params={})=>{
   const id=++seq;
   const reply=new Promise(r=>pending.set(id,r));
   await c.send('Target.sendMessageToTarget',{sessionId,message:JSON.stringify({id,method,params})});
   const data=await Promise.race([reply,new Promise(r=>setTimeout(()=>r({error:'timeout'}),7000).unref())]);
   if(data.error)throw Error(method+' '+JSON.stringify(data.error));return data.result;
 };
 await Promise.all(workers.slice(0,2).map(async w=>{
    const {sessionId:s}=await c.send('Target.attachToTarget',{targetId:w.targetId,flatten:false});
    for(const a of ['enable','setSamplingInterval','start'])await query(s,'Profiler.'+a,a==='setSamplingInterval'?{interval:2000}:{});
    await page.waitForTimeout(5100);
    const {profile:p}=await query(s,'Profiler.stop');
    console.log(w.url.split('/').at(-1),p.samples.length,p.nodes.length);
    console.log(p.nodes.sort((a,b)=>b.hitCount-a.hitCount).slice(0,18).map(n=>n.hitCount+' '+n.callFrame.functionName.slice(0,58)+' '+n.callFrame.url.split(':')[0]).join('\n'));
    await c.send('Target.detachFromTarget',{sessionId:s});
 }));
} finally{await browser.close();server.close()}
