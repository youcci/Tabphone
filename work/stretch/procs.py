from pathlib import Path
import collections,json,sys
h=collections.Counter()
name={}
sy=collections.defaultdict(collections.Counter)
pc=collections.defaultdict(collections.Counter)
for l in Path('stretch/names.log').read_text().splitlines():
 if l.startswith('TRACE MOTION') or not l.startswith('TRACE '):continue
 q=json.loads(l.split(' ',2)[2])
 names=collections.defaultdict(str)
 for a,v in zip(q[::2],q[1::2]):
  tag=a>>48
  root=(a&0xfffff000)
  if tag==1:sy[root][a&4095]+=v
  elif tag==2:pc[(a>>12)&0xfffff000][hex(a&0xffffff)]+=v
  elif a&4095>=16:names[root]+=chr(v-1000000)
  else:h[root]+=v
 name.update(names)
for a,v in h.most_common(12):
 print(f'{a:x}',name.get(a,''),round(v*100/sum(h.values()),1),sum(sy[a].values()),sy[a].most_common(4),pc[a].most_common(3))
