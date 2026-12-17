from pathlib import Path
src=Path('orbit/second/summary.py').read_text().split('for k,vs in sorted')[0]
exec(src)
assert len(d)==6
t='''The second build also counted successful grouped accesses that needed the second cache entry. The following medians cover three instrumented round trips. These counts describe the work performed across the four cores.

| Phase | Groups using the second entry | ARM64 transfers in those groups |
| --- | ---: | ---: |
'''
for phase in (0,2):
 for name,label in [('expand','Opening'),('collapse','Closing')]:
  vs=d[(name,phase)]
  assert len(vs)==3
  v=[statistics.median(c) for c in zip(*vs)]
  assert v[28]>=2*v[9]>0
  t+=f'| {label} to first '+('geometry' if phase==0 else 'matching surface')+' | '+' | '.join(f'{v[i]/1e6:.2f} million' for i in [9,28])+' |\n'
print(t)
Path('orbit/second/report.md').write_text(t)
