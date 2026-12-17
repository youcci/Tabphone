// Optional real-guest regression for measure.mjs, run after the timing sample.
// Keep the checkpoint in this test tab and give it to the normal file picker.
import assert from 'node:assert/strict';

export async function checkSave(page,screen,wait){
  await page.waitForTimeout(3000);
  await page.evaluate(()=>{
    const click=HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click=function(){
      if(this.download!=='Tabphone.tps')return click.call(this);
      HTMLAnchorElement.prototype.click=click;
      window.gotDownload=true;
    };
    const post=Worker.prototype.postMessage;
    Worker.prototype.postMessage=function(data,...args){
      if(data.type==='checkpoint'){
        Worker.prototype.postMessage=post;
        this.addEventListener('message',({data:reply})=>{
          if(reply.type==='saved')window.savedCheckpoint=reply;
        });
      }
      return post.call(this,data,...args);
    };
  });
  const began=Date.now();
  await page.click('#snapshot');
  await page.waitForFunction(()=>!!window.savedCheckpoint,undefined,{timeout:150000});
  const result=await page.evaluate(async()=>{
    const {blob,error}=window.savedCheckpoint;
    if(error||!window.gotDownload)throw Error(error||'No checkpoint');
    const bytes=new Uint8Array(await blob.slice(0,4096).arrayBuffer());
    const {hints,config,version}=JSON.parse(new TextDecoder().decode(bytes.subarray(0,bytes.indexOf(0))));
    if(!Number.isInteger(hints)||hints<=0||hints>131072*9||hints%9)throw Error('Incorrect JIT hint size');
    const records=new Uint8Array(await blob.slice(blob.size-hints).arrayBuffer());
    const view=new DataView(records.buffer);
    for(let i=9;i<records.length;i+=9){
      const a=view.getBigUint64(i-9,true),b=view.getBigUint64(i,true);
      if(a>b||a===b&&records[i-1]>=records[i+8])throw Error('Unsorted or duplicate JIT hints');
    }
    return {version,cores:config.cpus,bytes:blob.size,hints:hints/9};
  });
  console.log('Saved',result,'after ms',Date.now()-began);
  assert.equal(result.cores,4);
  await page.click('#stop');
  await page.evaluate(()=>{
    const dt=new DataTransfer();
    dt.items.add(new File([window.savedCheckpoint.blob],'Tabphone.tps'));
    const picker=document.getElementById('picker');
    picker.files=dt.files;
    picker.dispatchEvent(new Event('change'));
    window.savedCheckpoint=null;
    window.framesSeen=[];
    window.guestSample=null;
  });
  await page.click('#start');
  const timer=setInterval(async ()=>{
    const report=await page.evaluate(()=>({
      status:document.getElementById('status').textContent,
      hint:document.getElementById('hint').textContent.slice(0,128),
      frames:window.framesSeen.length,
      backend:document.getElementById('screen').dataset.backend,
      active:!!window.guestSample,time:document.getElementById('time').textContent,
      last:window.framesSeen.at(-1)?.home
    })).catch(()=>undefined);
    console.log('Observe',JSON.stringify(report));
    if(report?.frames)await page.locator('#screen').screenshot({path:'span/restore-screen.png',timeout:1500}).catch(()=>{});
  },5000);timer.unref();
  const restored=await page.waitForFunction(()=>{
    if(document.getElementById('start').hidden===false)return 'stopped';
    if(window.framesSeen.some(f=>f.home)&&window.guestSample)return 'home';
  },undefined,{timeout:60000}).catch(async error=>{
    const report=await page.evaluate(()=>({
      status:document.getElementById('status').textContent,
      frames:window.framesSeen.length,
      backend:document.getElementById('screen').dataset.backend,
      active:!!window.guestSample
    }));
    console.error('Restore timed out',report);
    throw error;
  });
  clearInterval(timer);
  assert.equal(await restored.jsonValue(),'home',await page.innerText('#hint'));
  console.log('Restored Home surface');
  await page.waitForTimeout(3000);
  const pos=await screen.boundingBox();
  await page.mouse.click(pos.x+.601*pos.width,pos.y+.416*pos.height,{delay:72});
  const reopened=await wait('clock');
  await page.waitForTimeout(4000);
  await page.click('[data-key="swipe"]');
  const returned=await wait('home');
  assert.ok(reopened.end>reopened.start&&returned.end>returned.start&&returned.start>reopened.end);
  assert.equal(await screen.evaluate(c=>c.dataset.backend),'WebGPU');
  console.log('New checkpoint completed Clock and Home');
}
