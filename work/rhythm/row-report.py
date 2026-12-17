from pathlib import Path
import collections,json,struct
h=[collections.Counter()for j in range(7)]
for l in Path('stretch/rhythm-rows.log').read_text().splitlines():
 if not(l.startswith('TRACE ') and '[' in l):continue
 q=json.loads(l.split(' ',2)[2])
 for a,v in zip(q[::2],q[1::2]):
  tag=a>>48;i=a&((1<<48)-1)
  if tag==6:h[tag][i]=v
  else:h[tag][i]+=v
print('rows/pixels',sum(h[0].values()),sum(k*v for k,v in h[0].items()))
for row in h[:6]:print([(hex(k),v)for k,v in row.most_common(5)])
for i,c in h[5].most_common(4):print(hex(i),c,[round(struct.unpack('<f',struct.pack('<I',h[6][i<<8|j]))[0],6) for j in range(20)])
