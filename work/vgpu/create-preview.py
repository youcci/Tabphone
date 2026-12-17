from pathlib import Path
src=Path('metal/preview.mjs').read_text()
s=src[:src.index(" await page.click('#start');")]+""" await page.click('#metal');
 await page.click('#start');
 await page.waitForFunction(()=>!document.querySelector('#start').hidden,null,{timeout:150000});
 assert.equal(await page.innerText('#status'),'Guest Metal verified');
 assert.match(await page.innerText('#log'),/Metal: IOSurface and shared events verified/);
 await page.bringToFront();
 await page.screenshot({path:'vgpu/ready.png'});
 console.log('READY',await page.title(),await page.innerText('#status'));
 await page.waitForEvent('close',{timeout:0});
} finally { await browser.close(); }
"""
Path('vgpu/preview.mjs').write_text(s)
