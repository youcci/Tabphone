from pathlib import Path
import statistics
def trial(name):
 times=[]
 for line in Path('perf/'+name+'.log').read_text().splitlines():
  f=line.split()
  if len(f)<8 or f[1]!='FRAME':continue
  dark,white,red=map(float,f[4:7])
  home=dark<4 and white>15 and red>5
  clock=86<dark<99 and white>1
  if len(times)==0 and home:times.append(float(f[2]))
  if len(times)==1 and clock:times.append(float(f[7][1:]))
  if len(times)==2 and home:times.append(float(f[7][1:]));break
 return times
for name in 'oldgpu oldgpu2 pairedold third pairednew'.split():print(name,trial(name))
