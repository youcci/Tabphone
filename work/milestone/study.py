from pathlib import Path
import subprocess as sp
f=Path('ms-app')
for path in Path('app').iterdir():
 if path.is_file():(f/path.name).write_bytes(path.read_bytes())
p=f/'motion.mjs';s=p.read_text()
s=s.replace('    if(!this.w)return;', '''    if(!this.w)return;
    const data=[];
    for(let i=0;i<events.length;i+=8){
      if(events[i]===4&&events[i+6]<190)continue;
      data.push([...events.slice(i,i+8)]);
    }
    if(data.length) console.log('TRACE '+Math.round(performance.now()),JSON.stringify(data));''')
s=s.replace('    this.reset();\n    if(frame.command', '''    console.log('TRACE '+Math.round(performance.now()),JSON.stringify([[9]]));
    this.reset();
    if(frame.command''')
p.write_text(s)
sp.run(['node',str(f/'build.mjs'),'../perf/ms-probe.html'],check=True)
