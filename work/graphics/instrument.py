from pathlib import Path
p=Path('app/measure.mjs')
s=p.read_text()
s=s.replace('    source.textContent=btoa(listener+atob(source.textContent));', '''    const timer=`
      const forward=self.postMessage.bind(self);
      self.postMessage=(d,...rest)=>{
        if(d?.command==='SwapEnd')d.sentAt=performance.timeOrigin+performance.now();
        forward(d,...rest);
      };
    `;
    source.textContent=btoa(timer+listener+atob(source.textContent));
    let sentAt;
    window.delivery=[];''')
s=s.replace("      if(data.type==='input')data.at=", """      if(data.type==='start')this.addEventListener('message',e=>{
        if(e.data.type==='frame')sentAt=e.data.sentAt;
      },true);
      if(data.type==='input')data.at=""")
s=s.replace('        this.onSubmittedWorkDone().then(()=>record(result,performance.now()));','''        const sent=sentAt;
        this.onSubmittedWorkDone().then(()=>{
          const at=performance.now();
          if(sent)window.delivery.push(performance.timeOrigin+at-sent);
          record(result,at);
        });''')
s=s.replace("    console.log('Final display and GPU commands',info);","""    console.log('Final display and GPU commands',info);
    const times=await page.evaluate(()=>window.delivery.sort((a,b)=>a-b));
    if(times.length){
      const percentile=p=>times[Math.ceil(p*times.length)-1].toFixed(2);
      console.log(times.length,'SwapEnd frames, worker post through GPU completion in ms, median',
                  percentile(0.5),'p95',percentile(0.95));
    }""")
s=s.replace("      assert.equal(info.backend,'WebGPU');","      assert.ok(times.length>=2,'Expected direct frame delivery');\n      assert.equal(info.backend,'WebGPU');")
p.write_text(s)
