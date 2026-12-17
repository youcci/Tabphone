from pathlib import Path
src=Path('app/measure.mjs')
s=Path('stretch/from-app/measure.mjs').read_text()
s=s.replace("const cycles=Number(process.env.CYCLES??1);","""// REALTIME checks every round trip, including the first after resume.
const realtime=process.env.REALTIME==='1';
const cycles=Number(process.env.CYCLES??(realtime?3:1));""")
s=s.replace("  const gate=process.env.MILESTONE==='1';","  const gate=realtime||process.env.MILESTONE==='1';")
s=s.replace('await page.evaluate(measureLayers=>{','await page.evaluate(({measureLayers,realtime})=>{').replace('  },measure);','  },{measureLayers:measure,realtime});')
s=s.replace('let pending,layer;', 'let pending,layer,sample;')
a=s.index('        gpu.writeBuffer=function')
b=s.index('          return buffer.call',a)
s=s[:a]+'''        let last;
        sample=(queue,kind,live)=>{
          sampler.drawImage(screen,0,0,100,216);
          const pixels=sampler.getImageData(0,0,100,216).data;
          let hash=0,changed=0;
          // Exclude the status bar and bottom indicator from the
          // response measurement. Ignore isolated pixels and quantization.
          for(let i=0;i<pixels.length;i+=4){
            for(let c=0;c<3;c++)hash=Math.imul(hash^pixels[i+c],0x01000193);
            if(last&&i>=400*13&&i<400*208&&
               Math.abs(pixels[i]-last[i])+Math.abs(pixels[i+1]-last[i+1])+
               Math.abs(pixels[i+2]-last[i+2])>30)changed++;
          }
          last=pixels;
          const submitted=performance.now();
          queue.onSubmittedWorkDone().then(()=>window.movement.push({
            submitted,at:performance.now(),kind,hash,live,changed
          }));
        };
        gpu.writeBuffer=function(target,...rest){
          if(target.label==='Layer geometry')layer=screen.dataset.transition;
'''+s[b:]
s=s.replace('if(layer){layer();layer=null;}', '''if(layer||realtime&&pending?.sent)sample(this,layer,!!pending?.sent);
        layer=null;''')
s=s.replace('          record(result,at);','          if(!realtime||sent)record(result,at);')
s=s.replace('addEventListener(\'click\',()=>{window.swiped=',"""addEventListener(realtime?'pointerdown':'click',()=>{window.swiped=""")
s=s.replace("    if(gate&&timing.seconds>=10)failures.push(key+' took at least 10 seconds');","""    const limit=realtime?(key==='clock'?2:1):10;
    if(gate&&timing.seconds>=limit)failures.push(key+' took at least '+limit+' seconds');""")
s=s.replace('          const frames=movement.filter(x=>x.kind===kind&&x.at>=start&&x.at<=end);','''          const interval=movement.filter(x=>x.submitted>=start&&x.at<=end);
          const draws=interval.filter(x=>x.kind===kind);
          const frames=realtime?draws.filter((x,j)=>!j||x.hash!==draws[j-1].hash):draws;''')
s=s.replace("          if(distinct<2||fps<15)failures.push('Below 15 FPS during '+kind);","""          if(realtime){
            const response=interval.find(x=>(x.kind===kind||x.live)&&x.changed>=20);
            const delay=response?response.at-start:Infinity;
            sample[kind+'ResponseMs']=+delay.toFixed(2);
            const endpoint=interval.findLast(x=>x.live);
            console.log(kind,'first visible change in ms',delay,'live final swap',!!endpoint);
            if(!endpoint)failures.push('Missing live swap during '+kind);
            if(delay>=250)failures.push(kind+' response reached 250 ms');
            if(distinct<2||fps<60)failures.push('Below 60 FPS during '+kind);
            // Averages can conceal a frozen layer. Allow a half-period of
            // scheduling jitter, never a full missed 60 Hz refresh.
            if(gap>25)failures.push('Frame gap over 25 ms during '+kind);
          }else if(distinct<2||fps<15)failures.push('Below 15 FPS during '+kind);""")
src.write_text(s)
