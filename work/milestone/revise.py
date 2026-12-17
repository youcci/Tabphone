from pathlib import Path
p=Path('app/motion.mjs');s=p.read_text()
s=s.replace('||!(scale>0&&scale<0.7)','').replace('        if(!near(rect[3],win.full?win.width:win.height))continue;', '''        // A release can start at any scale, depending on how much of
        // the finger trajectory the guest has already presented.
        if(win.full?!(scale>0&&scale<0.5):!(scale>0&&scale<=1.01))continue;
        if(!near(rect[3],win.full?win.width:win.height))continue;''')
p.write_text(s)
p=Path('milestone/measure.mjs');s=p.read_text()
s=s.replace('      let layer;', '''      let layer;
      const bufferCheck=new OffscreenCanvas(100,216).getContext('2d',{willReadFrequently:true});
      const sample=()=>{
        bufferCheck.drawImage(screen,0,0,100,216);
        let h=0;
        for(const x of bufferCheck.getImageData(0,0,100,216).data)h=Math.imul(h^x,0x01000193);
        return h;
      };''').replace('const obs=layer;', 'const obs=[...layer,sample()];')
s=s.replace("  await page.goto(url);", """  await page.goto(url);
  const seen=new Set();
  page.on('console',e=>{
    const row=e.text().split(' ');
    if(row[0]!=='DRAW'||seen.has(row[2]))return;
    if(row[2]==='expand'&&row[6]>.93||row[2]==='collapse'&&row[6]>.73)return;
    seen.add(row[2]);
    page.screenshot({path:'milestone/'+name+'-'+row[2]+'.png'}).catch(()=>{});
  });""")
Path('milestone/pixels.mjs').write_text(s)
