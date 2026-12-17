from pathlib import Path
import collections,json,struct
h=[collections.Counter()for j in range(31)]
def show():
 if not h[0]:return
 print('rows/pixels',sum(h[0].values()),sum(k*v for k,v in h[0].items()),'unique shape',len(h[3]),'rows',len(h[4]))
 for i,row in enumerate(h):
  if i>=0:print(i,[(str(k) if i==0 else hex(k),v)for k,v in row.most_common(5)])
for l in Path('lookup/lens.log').read_text().splitlines():
 if l.startswith('Cycle'):print(l)
 if not(l.startswith('TRACE ') and '[' in l):continue
 q=json.loads(l.split(' ',2)[2])
 for a,v in zip(q[::2],q[1::2]):
  a=int(a);v=int(v);tag=a>>48;i=a&((1<<48)-1)
  h[tag][i]+=v
show()

print([(n,sum(k*v for k,v in h[0].items()if k>=n),sum(v for k,v in h[0].items()if k>=n))for n in (1,32,64,128,256)])
