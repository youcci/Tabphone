from pathlib import Path
src=Path('geometry/screen.mjs').read_text()
s=src[:src.index('const info=')].replace('width:1450,height:1150},deviceScaleFactor:1','width:1380,height:884},deviceScaleFactor:2')
s=s.replace("await page.setInputFiles", """await page.evaluate(()=>{
  window.Worker=class extends Worker{
    constructor(...args){super(...args);
      this.addEventListener('message',({data})=>{
        if(data.type==='frame' && data.pixels){
          const {format,stride,w,h,pixels,command}=data;
          window.guestFrame={format,stride,w,h,command,pixels};
        }
      });
    }
  }
});
await page.setInputFiles""")
s+="""
async function shot(name){
  const first=await page.evaluate(()=>{
    const {pixels,...meta}=window.guestFrame;
    window.snapshot=new Uint8Array(pixels.slice(0));
    return {...meta,size:snapshot.length};
  });
  const dir='lens/'+tag+'-'+name;
  log(name,JSON.stringify(first));
  fs.writeFileSync(dir+'.json',JSON.stringify(first));
  const file=fs.openSync(dir+'.bin','w');
  for(let i=0;i<first.size;i+=2**20){
    const data=await page.evaluate(off=>snapshot.subarray(off,off+2**20).toBase64(),i);
    fs.writeSync(file,Buffer.from(data,'base64'));
  }
  fs.closeSync(file);
  await screen.screenshot({path:dir+'.png'});
}
try{
  await screen.waitFor({state:'visible',timeout:65000});
  await page.waitForTimeout(3600);
  log('display',await page.innerText('#format'));
  await shot('home');
  const b=await screen.boundingBox();
  await page.mouse.click(b.x+.61*b.width,b.y+(save.includes('Native')?.46:.416)*b.height,{delay:70});
  await page.waitForTimeout(17200);
  await shot('clock');
  await page.click('[data-key="swipe"]');
  await page.waitForTimeout(14000);
  const yy=b.y+.32*b.height;
  await page.mouse.move(b.x+.95*b.width,yy);
  await page.mouse.down();
  for(let j=1;j<=16;j++){
    await page.mouse.move(b.x+(.95-.926*j/16)*b.width,yy);
    await page.waitForTimeout(1250/16);
  }
  await page.mouse.up();
  await page.waitForTimeout(13500);
  await shot('second');
}finally{await browser.close();}
assert.deepEqual(before,stamps());
assert.deepEqual(requests,[url]);
log('closed, unchanged disks, one local request');
"""
Path('lens/capture.mjs').write_text(s)
