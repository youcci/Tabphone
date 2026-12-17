from pathlib import Path
src=Path('engine/base/measure.mjs').read_text()
s=src.replace('One app session, no external traffic.', 'One app session, no external traffic.\n// CYCLES repeats the same input sequence without resetting the JIT.')
s=s.replace("const [url,folder,saved]",'''const cycles=Number(process.env.CYCLES??1);
assert.ok(Number.isSafeInteger(cycles)&&cycles>0,'Expected a positive cycle count');
if(process.env.DRAG==='1')assert.equal(cycles,1,'Repeat the Clock sequence without DRAG');
const [url,folder,saved]''')
s=s.replace('  const failures=[];', '  const failures=[];\n  const results=[];')
s=s.replace("if(data.command==='SwapEnd')stamps.set", """if(data.type==='metrics')window.guestSample={steps:data.steps,time:data.seconds};
          if(data.command==='SwapEnd')stamps.set""")
s=s.replace('window.framesSeen.push({at,...result});','window.framesSeen.push({at,guest:window.guestSample,...result});')
s=s.replace('window.tapped=performance.now()', 'window.tapped=performance.now();window.beforeTap=window.guestSample').replace('window.swiped=performance.now()', 'window.swiped=performance.now();window.beforeSwipe=window.guestSample')
s=s.replace('return frame&&{start,end:frame.at,seconds:(frame.at-start)/1000};', '''if(!frame)return;
      const before=k==='clock'?window.beforeTap:window.beforeSwipe;
      const after=frame.guest;
      // The counters are sampled periodically. Only the GPU/paint
      // completion timestamps above determine the wall-time result.
      const estimate=before&&after?{
        guestSeconds:+(after.time-before.time).toFixed(2),
        millionInstructions:Math.round((after.steps-before.steps)/1e6)
      }:null;
      return {start,end:frame.at,seconds:(frame.at-start)/1000,estimate};''')
s=s.replace("    if(gate&&timing.seconds>=10)","    if(timing.estimate)console.log('Approximate guest work',timing.estimate);\n    if(gate&&timing.seconds>=10)")
a=s.index('    await page.mouse.click(')
b=s.index('    const times=await',a)
body=s[a:b].replace('const info=await','info=await').replace("    if(measure){","    const sample={clock:opened.seconds,home:closed.seconds};\n    if(measure){").replace("        if(distinct<2||fps<15)", "        sample[kind]=+fps.toFixed(2);\n        if(distinct<2||fps<15)")
body=body.replace("        const frames=movement.filter", "        const frames=movement.filter")
s=s[:a]+'''    let info;
    for(let i=0;i<cycles;i++){
      if(i)await page.waitForTimeout(4000);
      if(cycles>1)console.log('Cycle',i+1);
      const n=failures.length;
'''+''.join('  '+l+'\n' for l in body.splitlines())+'''      results.push(sample);
      if(cycles>1){
        for(let j=n;j<failures.length;j++)failures[j]='Cycle '+(i+1)+' '+failures[j];
      }
    }
    if(cycles>1){
      console.table(results);
      const median=key=>{
        const values=results.map(r=>r[key]).sort((a,b)=>a-b);
        const mid=Math.floor(values.length/2);
        return (values[mid]+values[values.length-1-mid])/2;
      };
      console.log('Median seconds for Clock and Home',median('clock'),median('home'));
    }
'''+s[b:]
Path('app/measure.mjs').write_text(s)
