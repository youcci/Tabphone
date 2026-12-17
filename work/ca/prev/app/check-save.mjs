// Optional real-guest regression for measure.mjs, run after the timing sample.
// Exercise the same download and picker as a user. Inspect only the header
// and hint records. The test owns a fresh private directory for this save.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

async function inspect(file){
  const fd=await fs.open(file,'r');
  try{
    const {size}=await fd.stat();
    const header=Buffer.alloc(4096);
    assert.equal((await fd.read(header,0,4096,0)).bytesRead,4096);
    const {version,config,hints}=JSON.parse(header.toString('utf8',0,header.indexOf(0)));
    assert.ok(['TAB2','TAB3'].includes(version));
    assert.equal(config.cpus,4);
    assert.ok(Number.isInteger(hints)&&hints>0&&hints<=131072*9&&hints%9===0);
    const records=Buffer.alloc(hints);
    assert.equal((await fd.read(records,0,hints,size-hints)).bytesRead,hints);
    for(let i=9;i<hints;i+=9){
      const a=records.readBigUInt64LE(i-9),b=records.readBigUInt64LE(i);
      assert.ok(a<b||a===b&&records[i-1]<records[i+8],'Unsorted or duplicate JIT hints');
    }
    return {version,cores:config.cpus,bytes:size,hints:hints/9};
  }finally{
    await fd.close();
  }
}

export async function checkSave(page,screen,wait,files){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'tabphone-checkpoint-'));
  const saved=path.join(dir,'Tabphone.tps');
  try{
    await page.waitForTimeout(3000);
    const began=Date.now();
    const [download]=await Promise.all([
      page.waitForEvent('download',{timeout:150000}),page.click('#snapshot')
    ]);
    assert.equal(download.suggestedFilename(),'Tabphone.tps');
    await download.saveAs(saved);
    console.log('Saved',await inspect(saved),'after ms',Date.now()-began);
    await page.click('#stop');
    await page.setInputFiles('#picker',[...files.slice(0,3),saved]);
    await page.evaluate(()=>{
      window.framesSeen=[];
      window.guestSample=null;
    });
    await page.click('#start');
    const restored=await page.waitForFunction(()=>{
      if(!document.getElementById('start').hidden)return 'stopped';
      if(window.framesSeen.some(f=>f.home)&&window.guestSample)return 'home';
    },undefined,{timeout:60000});
    assert.equal(await restored.jsonValue(),'home',await page.innerText('#hint'));
    console.log('Restored Home surface');
    await page.waitForTimeout(3000);
    const pos=await screen.boundingBox();
    const clockY=await screen.getAttribute('data-h')==='2532' ? .464 : .416;
    await page.mouse.click(pos.x+.601*pos.width,pos.y+clockY*pos.height,{delay:72});
    const reopened=await wait('clock');
    await page.waitForTimeout(4000);
    await page.click('[data-key="swipe"]');
    const returned=await wait('home');
    assert.ok(reopened.end>reopened.start&&returned.end>returned.start&&returned.start>reopened.end);
    assert.equal(await screen.evaluate(c=>c.dataset.backend),'WebGPU');
    console.log('New checkpoint completed Clock and Home');
  }finally{
    await fs.rm(saved,{force:true});
    await fs.rmdir(dir);
  }
}
