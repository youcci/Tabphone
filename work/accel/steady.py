from pathlib import Path
src=Path('milestone/pixels.mjs').read_text()
s=src.replace('  await page.waitForTimeout(2000);','  await page.waitForTimeout(Number(process.env.SETTLE||2000));')
s=s.replace("    console.log(\"Launch\",", """    const taskLines=async()=>{
      const rows=await page.locator('#log').textContent();
      const names=rows.split('\\n').filter(l=>/^\\s*\\d+\\s+-?\\d+\\s+\\S+\\s+\\d+:\\d+:\\d+\\s+\\w+/.test(l)).slice(-9);
      console.log('BUSY',names.map(l=>l.trim().split(/\\s+/).slice(-2).join(' ')).join(', '));
    };
    await taskLines();
    console.log("Launch",""")
s=s.replace('    if(i+1<Number(cycles))await page.waitForTimeout(3000);',"""    await taskLines();
    if(i+1<Number(cycles))await page.waitForTimeout(Number(process.env.GAP||3000));
    else if(process.env.SAVE==='1'){
      const fname='checkpoints/'+name+'.tps';
      assert.ok(!fs.existsSync(fname));
      await page.waitForTimeout(4500);
      const [d]=await Promise.all([page.waitForEvent('download',{timeout:150000}),page.click('#snapshot')]);
      await d.saveAs(fname);
      fs.chmodSync(fname,0o600);
      console.log('Saved',fname,fs.statSync(fname).size);
    }""")
Path('accel/steady.mjs').write_text(s)
