from pathlib import Path
src=Path('app/worker.mjs')
s=src.read_text().replace('  const steps=executed();',"""  if(!self.probed||now>self.probed+7200){
    const j=machine.jitStats();
    if(j){
      const o=Object.entries(j);
      for(let i=0;i<o.length;i+=21)console.log('ST'+i, JSON.stringify(Object.fromEntries(o.slice(i,i+21))));
      console.log('PERF',JSON.stringify(machine.perf()));
    }
    self.probed=now;
  }
  const steps=executed();""")
src.write_text(s)
