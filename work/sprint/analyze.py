import json,sys
fs=open('sprint/names.txt').read().split()
for line in open(sys.argv[1]):
 if line.startswith("PHASE"): print(line.strip())
 if not line.startswith("COUNTERS"):continue
 kind,st=line[9:].split(' ',1)
 data=json.loads(st)
 for stage,(before,after) in enumerate(zip(data,data[1:])):
  if not before or not after:continue
  total=[sum([after[i+32*j]-before[i+32*j] for j in range(4)]) for i in range(len(fs))]
  v=dict(zip(fs,total))
  if not v['executed']:continue
  print(kind,stage,' '.join(str(round((after[j*32]-before[j*32])/1e6)) for j in range(4)),'M','%.2f%%jit'%(100*v['jit_steps']/v['executed']),' '.join(f'{f}={round(v[f]/1000,1)}' for f in fs[2:] if v[f]>1000))
