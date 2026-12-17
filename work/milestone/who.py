from pathlib import Path
import collections,json
rows=Path('milestone/ms-warm.log').read_text().splitlines()
for l in rows:
 if not l.startswith('TRACE '):continue
 names=collections.defaultdict(list)
 x=json.loads(l.split(' ',2)[2])
 for a,v in zip(x[::2],x[1::2]):
  if a%4096>=16:
   names[hex(a&~4095)].append(chr(v-1000000))
 for k,v in names.items():print(k,''.join(v))
