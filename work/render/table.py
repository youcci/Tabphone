import re,statistics
from pathlib import Path
lines=[]
def timings(label):
 rows=[]
 for t in (1,2,3):
  f=Path('render/%s%d.log'%(label,t))
  s=f.read_text()
  assert s.count('SwapEnd frames')==1
  times=[float(v) for v in re.findall(r'candidate after (\d+\.\d+) s',s)]
  assert len(times)==2
  rows.append(times)
 return rows
def speeds(row):
 return ' | '.join('%.2f s'%x for x in row)
old=timings('precomp')
new=timings('renderjit')
for i,(o,n) in enumerate(zip(old,new),1):lines.append(f'| {i} | {speeds(o)} | {speeds(n)} |')
o,n=[[statistics.median(c) for c in zip(*trials)] for trials in [old,new]]
lines.append(f'| Median | {speeds(o)} | {speeds(n)} |')
print(*lines,sep='\n')
print('Time reductions',[(a-b)*100/a for a,b in zip(o,n)])
