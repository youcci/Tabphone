from pathlib import Path
import json
for b in ['arc','stacklink']:
 for suffix in ['first','repeat']:
  rows=Path(f'relay/{b}-{suffix}.log').read_text().splitlines()
  for i,t in enumerate(x for x in rows if x.startswith('TRACE ')):
   _,k,s=t.split(' ',2)
   d=json.loads(s)
   v=[q for q in d['moments']if q[-1]==k]
   a=[q for j,q in enumerate(v)if not j or q[2]!=v[j-1][2]]
   for x,y in zip(a,a[1:]):
    if y[0]-x[0]<=25:continue
    print(b,suffix,i,k,'gap',y[0]-x[0],x[0],y[0],'submits',x[1],y[1], 'same',sum(x[0]<q[0]<y[0] for q in v),'adjacent events',[(q[:3]) for q in d['events']if x[0]-230<q[0]<y[0]+30])
