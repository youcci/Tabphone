from pathlib import Path
import json,statistics
names='runs insns newruns newinsns saved indexing width misses tlb hit2way chain miss2 hit2 regions read write multiple simd flagsin flagsout basic page call out ret br blr budget ins2way - - total'.split()
assert len(names)==32
d={}
for line in open('orbit/second/sample.log'):
 if not line.startswith('COUNTERS'):continue
 k,st=line[9:].split(' ',1)
 data=json.loads(st)
 for phase,(a,b) in enumerate([(0,1),(1,3),(0,3)]):
  if not data[a] or not data[b]:continue
  total=[sum(data[b][i+32*j]-data[a][i+32*j] for j in range(4)) for i in range(32)]
  d.setdefault((k,phase),[]).append(total)
for k,vs in sorted(d.items()):
 v=[statistics.median(c)for c in zip(*vs)]
 print(*k,len(vs),' '.join(f'{name}={value/1e6:.2f}' for name,value in zip(names,v)if value>0))
