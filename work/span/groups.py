from pathlib import Path
import json,sys,statistics
names='steps runs small medium big cold one coldzero otherzero interp'.split()
rows=[]
for line in Path('span/'+(sys.argv[1] if len(sys.argv)>1 else 'route')+'.log').read_text().splitlines():
 if not line.startswith('TRACE '):continue
 t,g,s,k,*args=json.loads(line[6:])
 if k=='probe':probe=(t,args[1:]);continue
 if k=='start':
  current={'action':args[0],'start':probe}
  rows.append(current)
 elif k=='events' and 103 in args:current.setdefault('event',probe)
 elif k=='motion':current.setdefault('motion',probe)
def stats(a,b):
 vals=[sum(b[1][32*core+i]-a[1][32*core+i] for core in range(4))for i in range(32)]
 return b[0]-a[0],vals
for action in ['clock','home']:
 for st in ['start','event']:
  samples=[stats(row[st],row['motion']) for row in rows if row['action']==action and st in row and 'motion'in row]
  if not samples:continue
  t=statistics.median(s[0]for s in samples)
  print(action,st,len(samples),round(t,1),'ms')
  for j,key in enumerate(('springboard','other users','kernel')):
   avg=[statistics.median(s[1][i+10*j]for s in samples)for i in range(10)]
   print(key,' '.join(f'{name}={v:,}'for name,v in zip(names,avg)), 'ratio',round(avg[0]/max(1,avg[1])))
