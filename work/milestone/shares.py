from pathlib import Path
import collections,json,sys
all=collections.defaultdict(collections.Counter)
phase='idle'
for l in Path('milestone/ms-profile.log').read_text().splitlines():
 if l.startswith('Launch '):phase='reopen'
 if l.startswith('clock frame'):phase='app'
 if l.startswith('Input handoff swipe'):phase='swipe'
 if not l.startswith('TRACE '):continue
 q=json.loads(l.split(' ',2)[2])
 for a,v in zip(q[::2],q[1::2]):
  all[phase][a]+=v
for phase,x in all.items():
 total=sum(x.values())
 print(phase,round(total/1e9,1),'B', ' '.join(f'{a:x}:{v*100/total:.1f}%' for a,v in x.most_common(10)))
