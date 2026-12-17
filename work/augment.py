from pathlib import Path
p=Path('verify.mjs')
s=p.read_text().replace("path.resolve('inputs',name)", "path.resolve(process.env.DISK_DIR||'inputs',name)")
s=s.replace("      if(cmd==='tap'||cmd==='swipe'){","""      if(cmd==='left'||cmd==='right'){
        const box=await page.locator('#screen').boundingBox();
        const pos=i=>box.x+box.width*(cmd==='left'?.86-i*.06:.14+i*.06);
        await page.mouse.move(pos(0),box.y+.746*box.height);await page.mouse.down();
        for(let i=1;i<=12;i++){await page.mouse.move(pos(i),box.y+.746*box.height);await page.waitForTimeout(145);}
        await page.mouse.up();
      }
      if(cmd==='frame'){
        const frame=await page.evaluate(()=>document.querySelector('#screen').toDataURL());
        fs.writeFileSync(file('display.png'),Buffer.from(frame.split(',')[1],'base64'));
      }
      if(cmd==='tap'||cmd==='swipe'){""")
s=s.replace("if(cmd==='save')await save(a||'saved');","if(cmd==='save')await save(a||'saved').catch(e=>console.log('Download failed',e.message));")
p.write_text(s)
