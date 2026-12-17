from pathlib import Path
import collections,json,sys
sys.path.insert(0,'milestone/layer-study')
from q import lib
pages=collections.defaultdict(collections.Counter)
pcs=collections.defaultdict(collections.Counter)
libs=collections.defaultdict(collections.Counter)
def delta(p,q):
 return {k:str(int((v-p.get(k,0))/1000))+'k' for k,v in q.items() if v-p.get(k,0)>3000}
j={}; before={}
phase='setup';n=0
for l in Path('stretch/'+sys.argv[1]+'.log').read_text().splitlines():
 if l.startswith('Input handoff 0'):n+=1;phase='tap'+str(n);before=j.copy()
 if l.startswith('Input handoff swipe'):phase='home'+str(n);before=j.copy()
 if l.startswith('TRACE ') and '[' in l:
  q=json.loads(l.split(' ',2)[2])
  for a,v in zip(q[::2],q[1::2]):
   tag=a>>48
   pc=a&((1<<48)-1)
   z=phase+['/one','/kernel','/cold','/kcold'][tag]
   pcs[z][hex(pc)]+=v;pages[z][hex(pc>>12<<12)]+=v;libs[z][lib(pc)]+=v
 if l.startswith('JIT '):j.update(json.loads(l.split(' ',2)[2]))
 if l.startswith('TRACE ') and (' open ' in l or ' close ' in l) and not phase.endswith('mid'):
  print(phase,'first',l[:11],delta(before,j))
  phase+='mid';before=j.copy()
 if l.startswith(('clock frame','home frame')):
  print(phase,'end',l.strip(),delta(before,j))
  phase='idle'
for z,c in pcs.items():
 if z=='idle' or not z.startswith(('tap','home')):continue
 if 'mid' in z and 'tap1' not in z:continue
 print(z,sum(c.values()),c.most_common(5),libs[z].most_common(3))
