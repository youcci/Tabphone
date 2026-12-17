import json,sys
fs=open('hinge/fields.txt').read().split()
for line in open(sys.argv[1]):
 if not line.startswith("COUNTERS"):continue
 kind,st=line[9:].split(' ',1)
 data=json.loads(st)
 for stage,(before,after) in enumerate([(data[0],data[1]),(data[1],data[3])]):
  if not before or not after:continue
  total=[sum([after[i+32*j]-before[i+32*j] for j in range(4)]) for i in range(len(fs))]
  v=dict(zip(fs,total))
  if not v['executed']:continue
  print(kind,stage,round(v['executed']/1e6),'M',' '.join(f'{f}={v[f]}' for f in "epochs_tlbi wrapped tlbi_partial discarded jc_evicts resolves".split()))
