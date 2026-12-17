from pathlib import Path
import sys
for name in sys.argv[1:]:
 rows=Path('milestone/'+name+'.log').read_text().splitlines()
 print(name,[l for l in rows if 'candidate' in l][:4])
 for kind in ['expand','collapse']:
  draw=[l.split() for l in rows if l.startswith('DRAW ') and l.split()[2]==kind]
  if len(draw)<2:continue
  t=[float(d[1]) for d in draw]
  ids=len(set(d[-1] for d in draw)) if len(draw[0]) in [12,16] else len(set(tuple(d[3:])for d in draw))
  dt=(t[-1]-t[0])/1000
  print(kind,len(draw),ids,round(dt,3),round((ids-1)/dt,1),round(max(b-a for a,b in zip(t,t[1:])),1))
