from pathlib import Path
import json,re,collections,sys
fs=list(Path('perf').glob(sys.argv[1]+'-?.json'))
all=collections.Counter()
for f in fs:
 data=json.loads(f.read_text())
 c=collections.Counter()
 for n in data['nodes']:
  a=n['callFrame']['functionName']
  if a.startswith(('r0_','r1_')):
   x=int(a.split('_')[1],16)
   a='linux' if x>1<<60 else 'ikernel' if x<0x580000 else 'guest'
  elif a.startswith('_R'):
   a=re.sub(r'^.*?\d([a-zA-Z_]{3,})E?$',r'\1',a).strip('E')
   if len(a)>60:a=a[-45:]
  c[a]+=n['hitCount']
 all.update(c)
 print(f.name,sum(c.values()),' '.join(f'{k}={round(v*100/sum(c.values()),1)}%' for k,v in c.most_common(5)))
print(sum(all.values()))
for k,v in all.most_common(25):print(round(v*100/sum(all.values()),2),k)
