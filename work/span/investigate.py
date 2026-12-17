from pathlib import Path
src=Path('app/measure.mjs').read_text().replace("import('./check-save.mjs')","import('./investigate.mjs')")
Path('span/investigate-run.mjs').write_text(src)
s=Path('app/check-save.mjs').read_text().replace("  const restored=", """  const timer=setInterval(async ()=>{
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
  const restored=""").replace("  assert.equal(await restored.jsonValue()", "  clearInterval(timer);\n  assert.equal(await restored.jsonValue()")
Path('span/investigate.mjs').write_text(s)
Path('span/check-restart.sh').write_text(Path('span/restore.sh').read_text().replace('node app/measure.mjs','node span/investigate-run.mjs').replace('-resave.log','-investigate.log'))
