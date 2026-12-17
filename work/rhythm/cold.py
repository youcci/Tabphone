from pathlib import Path
src=Path('verify.mjs').read_text()
q=Path('stretch/qa.mjs').read_text()
server=q[q.index('import http'):q.index('assert.ok(/^http')].replace("const folder='inputs',saved='checkpoints/Settled.tps';","").replace('const url=', 'const site=')
src=src[:src.index('const N=')]+server+"""const N='rhythm/'+name;
"""+src[src.index('process.umask'):]
src=src[:src.index('const browser=')]+"""const browser=await chromium.launch({channel:'chromium',chromiumSandbox:true});
"""+src[src.index('const page='):]
src=src[:src.index('const site=process.')]+src[src.index('const original='):]
src=src.replace('let previous=', 'let screenshot=0;let previous=').replace('i<100000','i<930')
src=src.replace("c.hidden?0:c.toDataURL('image/jpeg',.4).length", "c.hidden?0:1+Number(c.dataset.swap||0)")
src=src.replace('if(r.frame&&r.frame!==last){','if(r.frame&&r.frame!==last&&Date.now()>screenshot){screenshot=Date.now()+10000;').replace("if(!n||n<50) fs.copyFileSync(file('frame.png'),file('frame-'+n+'.png'));","")
src=src.replace('if(Date.now()>stamp||last!==r.frame||r.stopped)', 'if(Date.now()>stamp||r.stopped)')
src=src.replace("if(cmd==='quit')break;", """if(cmd==='quit')break;
      if(cmd==='clock'){
        const b=await page.locator('#screen').boundingBox();
        await page.mouse.click(b.x+.601*b.width,b.y+.416*b.height,{delay:72});
      }""")
src=src.replace("if(cmd==='shot')await page.screenshot({path:file('shot.png'),fullPage:true});","if(cmd==='shot')await page.locator('#screen').screenshot({path:file('shot.png')});")
Path('rhythm/cold.mjs').write_text(src)
