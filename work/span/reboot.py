from pathlib import Path
src=Path('app/measure.mjs').read_text()
a="  assert.deepEqual(requests,[url]);"
assert src.count(a)==1
p=Path('span/reboot.mjs')
p.write_text(src.replace(a,"""  // Capture the same blob as the download, inside this isolated test page.
  // Stop the original machine completely before passing the file to the picker.
  await page.waitForTimeout(3000);
  await page.evaluate(()=>{
    const click=HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click=function(){
      if(this.download!=='Tabphone.tps')return click.call(this);
      HTMLAnchorElement.prototype.click=click;
      window.gotDownload=true;
    };
    const vm=window.Worker.prototype.postMessage;
    Worker.prototype.postMessage=function(data,...args){
      if(data.type==='checkpoint')this.addEventListener('message',({data:reply})=>{
        if(reply.type==='saved'){window.reply=reply;}
      });
      return vm.call(this,data,...args);
    };
  });
  const began=Date.now();
  await page.click('#snapshot');
  await page.waitForFunction(()=>!!window.reply,undefined,{timeout:150000});
  const result=await page.evaluate(async()=>{
    if(!window.gotDownload||window.reply.error)throw Error(window.reply.error||'No checkpoint');
    const blob=window.reply.blob;
    const bytes=new Uint8Array(await blob.slice(0,4096).arrayBuffer());
    const {hints,config,version}=JSON.parse(new TextDecoder().decode(bytes.subarray(0,bytes.indexOf(0))));
    const records=new Uint8Array(await blob.slice(blob.size-hints).arrayBuffer());
    const view=new DataView(records.buffer);
    for(let i=9;i<records.length;i+=9){
      const a=view.getBigUint64(i-9,true),b=view.getBigUint64(i,true);
      if(a>b||a===b&&records[i-1]>=records[i+8])throw Error('Non-canonical JIT hint');
    }
    return {version,cores:config.cpus,bytes:blob.size,hints:hints/9};
  });
  console.log('Saved',result,'after ms',Date.now()-began);
  assert.equal(result.cores,4);assert.ok(result.hints>0&&result.hints<=131072);
  await page.click('#stop');
  await page.evaluate(()=>{
    const dt=new DataTransfer();
    dt.items.add(new File([window.reply.blob],'Tabphone.tps'));
    const picker=document.getElementById('picker');
    picker.files=dt.files;
    picker.dispatchEvent(new Event('change'));
    window.reply=null;
    window.framesSeen=[];
    window.guestSample=null;
  });
  await page.click('#start');
  await page.waitForFunction(()=>window.framesSeen.some(f=>f.home),undefined,{timeout:60000});
  console.log('Restored fresh Home surface');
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
"""+a))
