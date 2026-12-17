from pathlib import Path
import collections,json,sys
h=collections.Counter()
pc=collections.Counter()
ops={}
for l in Path('milestone/ac-insn.log').read_text().splitlines():
 if not l.startswith('TRACE '):continue
 q=json.loads(l.split(' ',2)[2])
 for a,v in zip(q[::2],q[1::2]):
  tag=a>>48
  if tag==1:h[hex((a>>24)&63),a&0xffffff]+=v
  elif tag==2:pc[hex(a>>42&63),a&((1<<42)-1)]+=v
  elif tag==3:ops[a&((1<<42)-1)]=v-10000000000
print(h.most_common(16))
for (ec,a),v in pc.most_common(16):print(ec,hex(a),v,hex(ops.get(a,0)))
