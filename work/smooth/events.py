from pathlib import Path
import json,sys
for n in sys.argv[1:]:
 for i,l in enumerate(x for x in Path('smooth/'+n+'.log').read_text().splitlines() if x.startswith('TRACE ')):
  _,k,s=l.split(' ',2)
  d=json.loads(s)
  vs=[x for x in d['moments'] if x[-1]==k]
  distinct=[x for j,x in enumerate(vs) if not j or x[2]!=vs[j-1][2]]
  gap,x,y=max((y[0]-x[0],x,y)for x,y in zip(distinct,distinct[1:]))
  if gap<60 and i>1 or k=='expand':continue
  print(n,i,k,gap,x[0],y[0],vs[-1][0])
  for ev in d['events']:
    print(*ev[:3],ev[3])
