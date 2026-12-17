from pathlib import Path
import collections,json,glob,sys,re
counts=collections.Counter()
hot=collections.Counter()
for f in glob.glob('perf/'+sys.argv[1]+'-?.json'):
 items=json.load(open(f))['nodes']
 parent={i:n for n in items for i in n.get('children',[])}
 for n in items:
  a=n['callFrame']['functionName']
  if a.startswith('r0_') or a.startswith('r1_'): continue
  counts[a]+=n['hitCount']
  if not re.search('simd|helper|fpinsn|u128|multi3|ashlti|lshrti',a):continue
  t=n
  while t['id'] in parent:
   t=parent[t['id']]
   b=t['callFrame']['functionName']
   if b.startswith(('r0_','r1_')):break
  hot[b]+=n['hitCount']
for k,v in counts.most_common(24):print(v,k[24:140] if len(k)>45 else k)
print(hot.most_common(17))
