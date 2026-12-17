from pathlib import Path
import sys
for name in sys.argv[1:]:
 p=Path('perf/'+name+'.log')
 if not p.exists():continue
 t=[]
 for line in p.read_text().splitlines():
  if ' FRAME ' not in line:continue
  f=line.split()
  if not t:t.append(float(f[2]))
  d,w,r=map(float,f[4:7])
  if len(t)==1 and 86<d<99 and w>1:t.append(float(f[7][1:]))
  if len(t)==2 and d<4 and w>=15 and r>5:t.append(float(f[7][1:]))
 print(name,t)
