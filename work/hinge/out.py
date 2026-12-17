import json,sys,statistics
names=['EL1','Home','Display','Clock','running','widgets','input','other']
d={}
for line in open('hinge/domain.log'):
 if not line.startswith('COUNTERS'):continue
 kind,st=line[9:].split(' ',1)
 data=json.loads(st)
 for stage,(before,after) in enumerate([(data[0],data[1]),(data[1],data[3])]):
  if not before or not after:continue
  total=[sum([after[i+32*j]-before[i+32*j] for j in range(4)]) for i in range(32)]
  v=[total[i]+total[i+16] for i in range(8)]
  d.setdefault((kind,stage),[]).append(v)
  print(kind,stage,round(sum(v)/1e6),'M',' '.join('%s=%d/%d'%(names[i],round(v[i]/1e6),total[i+24])for i in range(8)if v[i]>1e5))
for k,vs in d.items():
 print(*k,' '.join('%s=%.1f%%'%(names[i],statistics.median(v[i]*100/sum(v) for v in vs)) for i in range(8)))
