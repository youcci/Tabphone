from pathlib import Path
p=Path('app/measure.mjs');s=p.read_text()
s=s.replace('  await page.evaluate(measureLayers=>{','''  const gate=process.env.MILESTONE==='1';
  const measure=gate||process.env.LAYERS==='1';
  const failures=[];
  if(measure)assert.notEqual(process.env.DRAG,'1','Use the Clock round trip for layer measurements');
  await page.evaluate(measureLayers=>{''')
s=s.replace("  },process.env.LAYERS==='1');","  },measure);")
s=s.replace('      return frame&&{seconds:(frame.at-start)/1000};','      return frame&&{start,end:frame.at,seconds:(frame.at-start)/1000};')
s=s.replace("    console.log(key,'frame candidate after', (await f.jsonValue()).seconds.toFixed(3),'s');", """    const timing=await f.jsonValue();
    console.log(key,'frame candidate after',timing.seconds.toFixed(3),'s');
    if(gate&&timing.seconds>=10)failures.push(key+' took at least 10 seconds');
    return timing;""")
s=s.replace("    await wait('clock');","    const opened=await wait('clock');").replace("    await wait('home');","    const closed=await wait('home');")
s=s.replace("    if(process.env.LAYERS==='1'){", "    if(measure){")
s=s.replace("        const frames=movement.filter(x=>x.kind===kind);","""        const {start,end}=kind==='expand'?opened:closed;
        const frames=movement.filter(x=>x.kind===kind&&x.at>=start&&x.at<=end);""")
s=s.replace("        const ms=frames.at(-1)?.at-frames[0]?.at;","        const ms=frames.length?frames.at(-1).at-frames[0].at:0;")
s=s.replace("        console.log(kind,{distinct,ms,fps,maxGapMs:gap});\n        assert.ok(distinct>=2&&fps>=15,'Below 15 FPS during '+kind);", """        const firstMs=frames.length?frames[0].at-start:null;
        const tailMs=frames.length?end-frames.at(-1).at:null;
        console.log(kind,{distinct,ms,fps,maxGapMs:gap,firstMs,tailMs});
        if(distinct<2||fps<15)failures.push('Below 15 FPS during '+kind);""")
s=s.replace('  assert.deepEqual(stamps(),before);','  assert.deepEqual(stamps(),before);\n  assert.deepEqual(failures,[],failures.join(\', \'));')
p.write_text(s)
