from pathlib import Path
import sys
import statistics
def observations(file):
 sys.argv=['a',file]
 scope={}
 exec(Path('span/groups.py').read_text().split('for action in')[0],scope)
 for action in ('clock','home'):
  r=[scope['stats'](row['event'],row['motion'])[1]for row in scope['rows']if row['action']==action and 'event'in row and 'motion'in row]
  assert len(r)==3,(action,file,len(r))
  yield r
def stats(rows):
 med=statistics.median
 return [med(x) for x in zip(*rows)]
for tag in sys.argv[1:]:
 for name,rows in zip(('Clock','Home'),observations(tag)):
  v=stats(rows)
  if tag=='kinds':
   print(tag,name,'return exits',v[3],'of',statistics.median(sum(r[:7])for r in rows),[round(100*r[3]/sum(r[:7]),1)for r in rows])
  else:
   rate=[round(1e6*r[5]/(r[0]+r[9])) for r in rows]
   fraction=[round(100*r[9]/(r[0]+r[9]),3) for r in rows]
   print(tag,name,v[:10],'exits/M',rate,'interpreter',fraction)
