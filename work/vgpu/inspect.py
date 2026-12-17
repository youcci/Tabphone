from pathlib import Path
import subprocess
p=Path('app/metal-pipeline.mjs')
s=p.read_text()
try:
 p.write_text(s.replace("      cmd.log('Pipeline descriptor '", """      if(vs==='fixed_vert_lph_spc'){
        for(const at of [64,72]){
          const p=u32(v,at),ct=u32(v,at+4);
          cmd.log('META '+at+' '+Array.from({length:ct},(_,i)=>[0,4,8].map(j=>u32(v,p+i*40+j)).join(',')).join(' '));
        }
        cmd.log('META attachment '+Array.from({length:30},(_,i)=>u32(v,128+i*4)).join(' '));
      }
      cmd.log('Pipeline descriptor '"""))
 subprocess.run(['node','app/build.mjs','../vgpu/research/Tabphone.html'],check=True)
finally:
 p.write_text(s)
