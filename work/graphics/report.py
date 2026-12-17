from pathlib import Path
import re,json
def bench(f):
 data=Path(f'perf/{f}.log').read_text()
 lines=data.splitlines()
 print(f,*[next((l.split('Δ')[-1].split(' ')[0] for l in lines if 'Δ' in l and ' FRAME ' in l and (float(l.split()[4])>86 and float(l.split()[4])<99 and float(l.split()[5])>1 if which=='clock' else float(l.split()[4])<4 and float(l.split()[5])>15 and float(l.split()[6])>5 and ' ACTION up' in data[:data.index(l)])),None) for which in ['clock','home']], 'direct',data.count('TEXTURE bgra8unorm'), 'panel',data.count('TEXTURE rgba8unorm'))
 if f=='release':
  print(*[l.split(' {')[-1][:160] for l in lines if ' FRAME ' in l][-1:])
  print([l for l in Path(f'perf/{f}-serial.log').read_text().splitlines() if l.startswith(('[display]','[vImage]'))][-2:])
for f in ['matchedprev','swap1','over1','over2','checkexpand','release']:bench(f)
