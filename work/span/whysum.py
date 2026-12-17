from pathlib import Path
import sys
sys.argv=['s','kinds']
exec(Path('span/groups.py').read_text().split('for action in')[0])
for action in ['clock','home']:
 for k in ['event','start']:
  samples=[stats(row[k],row['motion'])for row in rows if row['action']==action and k in row and 'motion' in row]
  if not samples:continue
  t=statistics.median(s[0]for s in samples)
  print(action,k,len(samples),round(t,1),'ms')
  for j,key in enumerate(('SpringBoard','Others')):
   avg=[statistics.median(s[1][i+15*j]for s in samples)for i in range(15)]
   print(key,' '.join(f'{name}={v/1000:.1f}'for name,v in zip('same BL B ret br blr time absent new 2-3 4-7 8-15 16-31 32-63 64+'.split(),avg)))
