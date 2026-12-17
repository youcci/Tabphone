from pathlib import Path
import subprocess
p=Path('app/metal-commands.mjs')
s=p.read_text()
try:
 p.write_text(s.replace('    const signals=new Map();', """    if(ops.length>5)this.log('stream '+ops.slice(0,36).map(([op])=>op).join(','));
    for(const [op,v] of ops.slice(0,10))if(op===1)this.log('pass '+[0,4,8,12,16,20,24,88,152,200,204].map(i=>u32(v,i)).join(',')+' '+v.byteLength);
    const signals=new Map();"""))
 subprocess.run(['node','app/build.mjs','../vgpu/research/Tabphone.html'],check=True)
finally:
 p.write_text(s)
