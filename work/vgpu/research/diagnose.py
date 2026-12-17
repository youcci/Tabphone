from pathlib import Path
import re,subprocess
pth=Path('vgpu/research')
cases={}
s=(pth/'system2.log').read_text()
for vs,fs in re.findall(r'META 64 ([0-9 ,]+)\n\[GPU\] META 72 ([0-9 ,]+)',s):
 key=(vs,fs)
 if key in cases:continue
 cases[key]=len(cases)
 if len(cases)>1:
  print('variant',len(cases),[list(set(one.split())-set(two.split())) for one,two in zip(key,next(iter(cases)))])
  (pth/'system.log').write_text('META 64 '+vs+'\nMETA 72 '+fs+'\n')
  for f in ['fixed_vert_lph_spc','fixed_frag_lph_cph']:
   inp=subprocess.Popen(['node','metal/file.mjs'],stdout=subprocess.PIPE)
   out=subprocess.run(['metal-bridge/target/debug/examples/fixed',f],stdin=inp.stdout,stdout=subprocess.PIPE).stdout.decode()
   print(out.splitlines()[1])
   print('Outputs:',re.findall(r'name: Some\("([^"]+)"\) \}',next((l for l in out.splitlines() if l.startswith('OUT ')),'')))
   print('Args:', [l[4:38] for l in out.splitlines() if l.startswith('ARG ')][:12])
   print('Ops:',set(l[3:].split(' ')[0] for l in out.splitlines() if l.startswith('OP ')))
print(len(cases),'distinct configurations')
