from pathlib import Path
import subprocess as sp
f=Path('ms-app')
for path in Path('app').iterdir():
 if path.is_file():(f/path.name).write_bytes(path.read_bytes())
p=f/'motion.mjs';s=p.read_text()
s=s.replace('    if(!this.active)return;', '''    if([...this.layers.values()].some(e=>e[SCALE])) {
       const out=[...this.layers.values()].filter(e=>e[SCALE]).map(e=>[e.full,e[SCALE]?.value[0],e[POSITION]?.value,e[BOUNDS]?.value,e[OPACITY]?.value?.[0]]);
       console.log('TRACE '+Math.round(performance.now())+' '+JSON.stringify(out));
    }
    if(!this.active)return;''')
p.write_text(s)
sp.run(['node',str(f/'build.mjs'),'../perf/ms-geo.html'],check=True)
