from pathlib import Path
import json
from statistics import median
keys=Path('chron/keys').read_text().splitlines()
def timeline(path):
 trials=[]
 for l in Path(path).read_text().splitlines():
  if not l.startswith('TRACE '):continue
  t,g,s,k,*args=json.loads(l[6:])
  if k=='start':
   t0,g0,s0=t,g,s
   trials.append((args[0],{}))
  act,d=trials[-1]
  val=(round(t-t0,1),round(g-g0,1),round((s-s0)/1e6,2))
  for el in args or [None]:
   label=(f'CA{el}' if el<100 else keys[el-100]) if k=='events' else k+(''+str(el) if el!=None else '')
   d.setdefault(label,val)
 return trials
if __name__=='__main__':
 import sys
 for name in sys.argv[1:]:
  trials=timeline(name)
  for act,d in trials:
   print(act,' '.join(str(v[0])+' '+k.split('::')[-1].split(':')[0] for k,v in d.items()))
  for a in ('clock','home'):
   dd=[d for act,d in trials if act==a]
   if not dd:continue
   for k in dd[-1]:
    if any(k not in d for d in dd):continue
    print(a,k,[round(median(v),2)for v in zip(*(d[k]for d in dd))])
