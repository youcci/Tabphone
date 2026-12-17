from pathlib import Path
import sys,json
for b in sys.argv[1:]:
 rows=Path(f'smooth/{b}.log').read_text().splitlines()
 for i,t in enumerate(x for x in rows if x.startswith('TRACE ')):
   _,k,s=t.split(' ',2)
   d=json.loads(s)
   v=[q for q in d['moments']if q[-1]==k]
   a=[q for j,q in enumerate(v)if not j or q[2]!=v[j-1][2]]
   print(b,i,k,len(a),'span',a[0][0],a[-1][0],'events',[(x[0],x[2]) for x in d['events']if x[0]>a[0][0]-30][:18])
   for x,y in zip(a,a[1:]):
    if y[0]-x[0]<=25:continue
    print('gap',y[0]-x[0],x[0],y[0],'submits',x[1],y[1], 'same',sum(x[0]<q[0]<y[0] for q in v),'ticks',[q for q in d['ticks']if x[1]-10<=q[1]<=y[1]+1][:8],'adjacent events',[(q[:3]) for q in d['events']if x[0]-230<q[0]<y[0]+30])
