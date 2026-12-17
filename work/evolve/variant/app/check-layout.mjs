// Exercise the packaged UI with synthetic frames. No guest files required.
// check-browser.mjs separately exercises real devices and WebGPU.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';

const browser=await chromium.launch({chromiumSandbox:true,channel:process.env.CHROME?undefined:'chromium',
  executablePath:process.env.CHROME||undefined});
try{
  const page=await browser.newPage({viewport:{width:1376,height:882}});
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.addInitScript(()=>{
    // Use Canvas to inspect exact image placement, independently of adapter availability.
    Object.defineProperty(navigator,'gpu',{value:undefined});
    window.Worker=class {
      constructor(){window.vmTest=this;}
      postMessage(message){
        if(message.type==='start'){
          this.compact=message.compact;
          this.onmessage({data:{type:'config',compact:!!message.resume||message.compact,cpus:1}});
        }
        if(message.type==='input')this.input=message;
      }
      frame(w,h){
        const pixels=new Uint32Array(w*h).fill(0xff70ba40).buffer;
        this.onmessage({data:{type:'frame',pixels,w,h}});
      }
      terminate(){}
    };
  });
  await page.goto(pathToFileURL(process.argv[2]||'Tabphone.html').href);
  const files=['Image','rootfs.img','data.img'].map(name=>({name,mimeType:'application/octet-stream',buffer:Buffer.from([1])}));
  const picker=page.locator('#picker'),compact=page.locator('#compact');
  await picker.setInputFiles(files);
  assert.equal(await compact.isChecked(),false);
  await page.click('#start');
  assert.equal(await page.evaluate(()=>vmTest.compact),false);
  for(const [w,h] of [[1170,2532],[780,1688],[640,1384],[1024,768]]){
    await page.evaluate(([w,h])=>vmTest.frame(w,h),[w,h]);
    assert.ok(await page.isHidden('#glass-label'));
    for(const [width,height] of [[1376,882],[980,800],[390,844]]){
      await page.setViewportSize({width,height});
      const screen=page.locator('#screen');
      await screen.scrollIntoViewIfNeeded();
      const bounds=await screen.boundingBox();
      assert.ok(Math.abs(bounds.width*h/w-bounds.height)<0.1,'Image and bezel must agree');
      const inside=await screen.evaluate(canvas=>{
        const r=canvas.getBoundingClientRect(),stage=canvas.closest('.stage').getBoundingClientRect();
        return r.left>=stage.left&&r.right<=stage.right&&r.top>=stage.top&&r.bottom<=stage.bottom;
      });
      assert.ok(inside);
      for(const [x,y] of [[.5,.01],[.125,.86],[.92,.5],[.5,.997]]){
        await page.mouse.click(bounds.x+x*bounds.width,bounds.y+y*bounds.height);
        const point=await page.evaluate(()=>vmTest.input);
        assert.equal(point.phase,2);
        assert.ok(Math.abs(point.x-x)<.005&&Math.abs(point.y-y)<.005,'Pointer and guest pixels must agree');
      }
    }
  }
  await page.click('#stop');
  await picker.setInputFiles([{...files[0],name:'legacy.tps'}]);
  assert.ok(await compact.isHidden());
  await page.click('#start');
  await page.evaluate(()=>vmTest.frame(640,1384));
  assert.match(await page.innerText('#hint'),/older narrow display/);
  await page.click('#stop');
  await page.click('#resumeFile');
  assert.ok(await compact.isVisible()&&!(await compact.isChecked()));
  await compact.check();
  assert.match(await page.innerText('#hint'),/crowd the dock/);
  await page.click('#start');
  assert.equal(await page.evaluate(()=>vmTest.compact),true);
  assert.deepEqual(errors,[]);
  console.log('Display layout, touch mapping, saved display and cold boot controls passed');
}finally{
  await browser.close();
}
