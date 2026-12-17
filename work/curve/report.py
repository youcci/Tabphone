from pathlib import Path
import collections,json,struct
h=[collections.Counter()for j in range(8)]
def show():
 if not h[0]:return
 print('rows/pixels',sum(h[0].values()),sum(k*v for k,v in h[0].items()),'unique shape',len(h[3]),'rows',len(h[4]))
 for i,row in enumerate(h):
  if i not in (3,4):print(i,[(str(k) if i==0 else hex(k),v)for k,v in row.most_common(5)])
for l in Path('curve/sample.log').read_text().splitlines():
 if l.startswith('Cycle'):print(l)
 if not(l.startswith('TRACE ') and '[' in l):continue
 q=json.loads(l.split(' ',2)[2])
 for a,v in zip(q[::2],q[1::2]):
  tag=a>>48;i=a&((1<<48)-1)
  h[tag][i]+=v
show()
