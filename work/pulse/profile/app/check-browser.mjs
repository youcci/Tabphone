// Optional local end-to-end check with the file or the launcher's loopback URL.
// BOOT=1 tests early boot. FRAME=1 waits for pixels. RESUME=path also checks restore.
import {chromium} from 'playwright-core';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const [html,folder]=process.argv.slice(2);
const loopback=/^http:\/\/127\.0\.0\.1:\d+\//.test(html);
const site=loopback?html:pathToFileURL(path.resolve(html)).href;
const files=['Image','rootfs.img','data.img'].map(name=>path.resolve(folder,name));
const before=files.map(f=>fs.statSync(f).mtimeMs);
const gpu=process.env.WEBGPU==='1';
const browser=await chromium.launch({channel:gpu&&!process.env.CHROME?'chromium':undefined,executablePath:process.env.CHROME||undefined,chromiumSandbox:true});
try{
  const tab=await browser.newPage({viewport:{width:1350,height:840}});
  const requests=[],errors=[];
  tab.on('pageerror',err=>errors.push(err.message));
  tab.on('request',req=>{if(/^https?:/.test(req.url()))requests.push(req.url());});
  if(gpu)await tab.addInitScript(()=>{
    const request=GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice=async function(...args){
      return window.testDevice=await request.apply(this,args);
    };
  });
  await tab.goto(site);
  assert.equal(await tab.evaluate(()=>self.crossOriginIsolated),loopback);
  assert.equal(await tab.locator('#start').isEnabled(),false);
  const client=await tab.context().newCDPSession(tab);
  const box=await tab.locator('#drop').boundingBox();
  for(const type of ['dragEnter','dragOver','drop']){
    await client.send('Input.dispatchDragEvent',{type,x:box.x+25,y:box.y+10,
      data:{items:[],files,dragOperationsMask:1}});
  }
  await tab.waitForSelector('#attached',{timeout:3000});
  assert.equal(await tab.isChecked('#compact'),false,'Fresh boots must use the original panel');
  assert.equal(await tab.isVisible('#cores'),loopback);
  await tab.click('#tools'); await tab.click('#start');
  await tab.waitForFunction(()=>document.querySelector('#status').textContent==='Booting Linux');
  await tab.click('#pause');
  await tab.waitForTimeout(300);
  assert.equal(await tab.innerText('#status'),'Paused');
  await tab.click('#pause');
  await tab.waitForSelector('#start',{timeout:120_000});
  const log=await tab.innerText('#log');
  for(const term of ['WEB-DF=0','/System/Cryptexes/OS','Mach Virtual Memory Statistics','WEB-EXIT=0'])assert.ok(log.includes(term),term);
  console.log('iOS tools passed.');
  if(process.env.BOOT||process.env.FRAME||process.env.RESUME){
    await tab.click('#os');
    if(process.env.RESUME){
      await tab.setInputFiles('#picker',path.resolve(process.env.RESUME));
      assert.equal(await tab.locator('#compact').isDisabled(),true);
      assert.equal(await tab.locator('#compact').isHidden(),true);
      assert.equal(await tab.innerText('#start'),'Resume');
    }
    const start=Date.now();
    await tab.click('#start');
    const marker=process.env.RESUME?'Restored checkpoint':'Early boot complete';
    await tab.waitForFunction(m=>document.querySelector('#log').textContent.includes(m)||!document.querySelector('#start').hidden,marker,{timeout:360000});
    assert.ok((await tab.textContent('#log')).includes(marker),await tab.innerText('#hint'));
    console.log(marker);
    if(process.env.FRAME){
      await tab.waitForSelector('#screen',{timeout:2400000});
      console.log('Frame received',await tab.innerText('#format'),(Date.now()-start)/1000,'s');
      if(gpu){
        assert.equal(await tab.getAttribute('#screen','data-backend'),'WebGPU');
        if(process.env.DIRECT==='1'){
          await tab.waitForSelector('#screen[data-swap]',{timeout:30000});
          console.log('Direct guest display',await tab.innerText('#format'));
        }
        if(process.env.GLASS==='1'){
          await tab.waitForSelector('#glass');
          await tab.check('#glass');
          await tab.waitForSelector('#screen[data-glass="2"]');
          await tab.uncheck('#glass');
          await tab.waitForSelector('#screen:not([data-glass])');
          await tab.check('#glass');
          await tab.waitForSelector('#screen[data-glass="2"]');
          if(process.env.METAL==='1'){
            await tab.waitForSelector('#screen[data-metal-state="ready"][data-metal="2"][data-metal-variants="3"]');
            console.log('QuartzCore dock and Search pipelines verified');
          }
          console.log('Home Screen glass switched off and on.');
        }
        if(process.env.BACKDROP==='1'){
          await tab.check('#glass');
          await tab.waitForSelector('#screen[data-swap][data-glass="2"]');
          const box=await tab.locator('#screen').boundingBox();
          const x=box.x+.86*box.width;
          await tab.mouse.move(x,box.y+.005*box.height);
          await tab.mouse.down();
          for(let i=1;i<=16;i++){
            await tab.mouse.move(x,box.y+(.005+.645*i/16)*box.height);
            await tab.waitForTimeout(42);
          }
          await tab.mouse.up();
          await tab.waitForFunction(()=>{
            const d=document.querySelector('#screen').dataset;
            return +d.glass>=4&&+d.backdrop>100;
          },undefined,{timeout:90000});
          if(process.env.MATERIALS==='1'){
            await tab.waitForFunction(()=>{
              const d=document.querySelector('#screen').dataset;
              return d.earlyBackdrop==='1'&&+d.prepared>0&&+d.materialShapes>=4&&(+d.materialKinds&24)===24;
            },undefined,{timeout:30000});
            console.log('Early WebGPU backdrop and material verified');
          }
          if(process.env.METAL==='1'){
            await tab.waitForSelector('#screen[data-metal-state="ready"][data-metal-variants="4"]');
            assert.ok(+await tab.getAttribute('#screen','data-metal')>=4);
            console.log('QuartzCore Control Center pipeline verified');
          }
          console.log('Control Center backdrop verified',await tab.getAttribute('#screen','data-backdrop'));
        }
        await tab.evaluate(()=>window.testDevice.destroy());
        await tab.waitForSelector('#screen[data-backend="Canvas"]');
        assert.ok(await tab.isHidden('#glass-label'));
        assert.equal(await tab.getAttribute('#screen','data-glass'),null);
        assert.equal(await tab.getAttribute('#screen','data-backdrop'),null);
        assert.equal(await tab.getAttribute('#screen','data-captured'),null);
        for(const key of ['metal','metal-state','metal-variants','early-backdrop','mixed-backdrop','material-requests','material-shapes','prepared','material-kinds'])
          assert.equal(await tab.getAttribute('#screen','data-'+key),null);
        console.log('Live GPU device loss recovered with Canvas.');
      }
      await tab.click('#pause');
      await tab.waitForTimeout(1500);
      const time=await tab.innerText('#time');
      await tab.waitForTimeout(1500);
      assert.equal(await tab.innerText('#time'),time);
      if(gpu)assert.equal(await tab.getAttribute('#screen','data-backend'),'Canvas');
      await tab.click('#pause');
      await tab.waitForFunction(t=>document.querySelector('#time').innerText!==t,time,{timeout:120000});
      console.log('Guest resumed and clock advanced.');
    }
    await tab.click('#stop');
  }
  assert.deepEqual(errors,[]);
  assert.deepEqual(requests,loopback?[site]:[]);
  assert.deepEqual(files.map(f=>fs.statSync(f).mtimeMs),before);
  console.log('Input timestamps unchanged. HTTP requests:',requests.length);
}finally{
  await browser.close();
}
