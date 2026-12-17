from pathlib import Path
import collections,json,sys
h=collections.defaultdict(collections.Counter)
for l in Path('stretch/'+sys.argv[1]+'.log').read_text().splitlines():
 if not(l.startswith('TRACE ') and '[' in l):continue
 q=json.loads(l.split(' ',2)[2])
 for a,v in zip(q[::2],q[1::2]):
  tag=a>>48;i=a&((1<<48)-1)
  h[tag][i]+=v
for k,row in sorted(h.items()):print(k,sum(row.values()),[(hex(x),v)for x,v in row.most_common(5)])
