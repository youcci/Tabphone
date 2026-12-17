from pathlib import Path
src=Path('pathopt/trimsum.py').read_text().split('for (kind,phase)')[0]
exec(src)
assert len(d)==6
text='''A separate diagnostic build replayed three round trips with counters on the executed paths. For each region it also counted how many integer loads and stores the old shared entry and exit would have issued on the same invocation. The table shows median reductions across the three runs. It counts Wasm accesses to the integer register file including SP. It excludes registers passed as arguments, SIMD registers, condition codes, and guest data reads and writes. The instrumentation adds work, so its timing is excluded.

| Interval from input | Register loads avoided | Register stores avoided | Fewer loads | Fewer stores |
| --- | ---: | ---: | ---: | ---: |
'''
for phase in (0,2):
 for kind,label in [('expand','Opening'),('collapse','Closing')]:
  vs=d[(kind,phase)]
  assert len(vs)==3
  saved=[statistics.median(v[i]-v[i+2]-v[i+4] for v in vs)for i in range(2)]
  percent=[statistics.median(100*(1-(v[i+2]+v[i+4])/v[i])for v in vs)for i in range(2)]
  text+=f'| {label} to first '+('geometry' if phase==0 else 'matching surface')+' | '+' | '.join(f'{v/1e6:.2f} million' for v in saved)+' | '+' | '.join(f'{v:.1f}%' for v in percent)+' |\n'
  print(kind,phase,'M instructions',round(statistics.median(v[31]for v in vs)/1e6),'flag reductions %',round(statistics.median(100*(1-v[13]/v[12])for v in vs),2))
Path('pathopt/counts.md').write_text(text)
print(text)
