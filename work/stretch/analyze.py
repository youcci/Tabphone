from pathlib import Path
import collections,json,glob,sys,re
counts=collections.Counter()
hot=collections.Counter()
hot1=collections.Counter()
pages=collections.Counter()
for f in glob.glob('stretch/'+sys.argv[1]+'-?.json'):
 items=json.load(open(f))['nodes']
 parent={i:n for n in items for i in n.get('children',[])}
 for n in items:
  a=n['callFrame']['functionName']
  counts[a if not a.startswith(('r0_','r1_')) else a[0:2]]+=n['hitCount']
  t=n
  while not t['callFrame']['functionName'].startswith(('r0_','r1_')) and t['id'] in parent:
   t=parent[t['id']]
  b=t['callFrame']['functionName']
  if b.startswith(('r0_','r1_')):
   hot[b]+=n['hitCount']
   if b!=a:hot1[b]+=n['hitCount']
   x=int(b.split('_')[1],16)
   pages[hex(x>>14<<14)]+=n['hitCount']
total=sum(counts.values())
for k,v in counts.most_common(24):print(round(100*v/total,2),k[:164])
print('by region',[(k,v,hot1[k]) for k,v in hot.most_common(21)])
print('by page',pages.most_common(20))
