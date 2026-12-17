from pathlib import Path
src=Path('lens/package.sh').read_text()
s=src.replace('lens/','capture/').replace('pass 40','pass 45')
s=s[:s.index('for artifact')] + """grep -q '139 passed; 0 failed' capture/release.log
grep -q 'Control Center backdrop verified' capture/recheck.log
grep -q 'backdrop":"[1-9]' capture/home.log
grep -q 'backdrop":"[1-9]' capture/clock.log
""" +s[s.index('grep -q \'pass'):]
s=s.replace('capture/live.log','capture/home.log').replace('capture/ccfinal.log','capture/clock.log').replace('capture/live-home.png','capture/home-home.png').replace('capture/live-clock.png','capture/clock-app.png').replace('capture/ccfinal-settled.png','capture/home-settled.png').replace('capture/live-second.png','lens/live-second.png')
s=s.replace('chmod 600 ../outputs/Tabphone-{Page2,ControlCenter}.png','cp capture/clock-settled.png ../outputs/Tabphone-ControlCenter-Clock.png\nchmod 600 ../outputs/Tabphone-{Page2,ControlCenter,ControlCenter-Clock}.png')
Path('capture/package.sh').write_text(s)
s=Path('lens/verify.sh').read_text().replace('lens/live-home.png','capture/home-home.png').replace('lens/live-clock.png','capture/clock-app.png').replace('lens/ccfinal-settled.png','capture/home-settled.png').replace('lens/performance.md','capture/performance.md').replace('unzip -tq','cmp capture/clock-settled.png "$out/Tabphone-ControlCenter-Clock.png"\nunzip -tq').replace("for rel in [","for rel in ['Vetro/crates/vetro-machine/src/backdrop.rs','Vetro/crates/vetro-machine/src/lib.rs',")
Path('capture/verify.sh').write_text(s)
s=Path('lens/preview.mjs').read_text().replace(" await page.screenshot({path:'lens/preview.png'});", """ if(await page.isChecked('#glass')){
   const b=await page.locator('#screen').boundingBox();
   const x=b.x+.862*b.width;
   await page.mouse.move(x,b.y+.005*b.height);
   await page.mouse.down();
   for(let j=1;j<=16;j++){
     await page.mouse.move(x,b.y+(.005+.645*j/16)*b.height);
     await page.waitForTimeout(42);
   }
   await page.mouse.up();
   await page.waitForFunction(()=>+document.querySelector('#screen').dataset.backdrop>100,undefined,{timeout:42000}).catch(()=>{});
   await page.waitForTimeout(3500);
   console.log('Active cells',await page.locator('#screen').getAttribute('data-backdrop'));
 }
 await page.bringToFront();""").replace('geometry/ready.png','capture/ready.png')
Path('capture/preview.mjs').write_text(s)
