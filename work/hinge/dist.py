import collections,json
rows=[]
for i,l in enumerate(open('stretch/names.log'),1):
 if not l.startswith('TRACE ') or l.startswith('TRACE MOTION'):continue
 q=json.loads(l.split(' ',2)[2])
 names=collections.defaultdict(str)
 v=collections.Counter()
 for a,x in zip(q[::2],q[1::2]):
  tag=a>>48
  root=(a&0xfffff000)
  if tag!=0:continue
  if a&4095>=16:names[root]+=chr(x-1000000)
  else:v[root]+=x
 groups=collections.Counter()
 for a,x in v.items(): groups[names.get(a,'Unknown')]+=x
 rows.append((i,groups))
for start,end in [(32,42),(99,104),(43,72),(105,138)]:
 c=collections.Counter()
 for i,counts in rows:
  if start<=i<=end:c+=counts
 print(start,end,sum(c.values()),', '.join('%s %.1f%%'%(k,v*100/sum(c.values()))for k,v in c.most_common(5)))
