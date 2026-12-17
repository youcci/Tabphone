from pathlib import Path
src=Path('orbit/measured.py').read_text().split('for k,vs in sorted')[0]
exec(src)
assert len(d)==6
t='''Three additional round trips counted the instructions in successful groups that the previous JIT would have split. The lookup savings estimate compares the new grouping with the old width, addressing and register rules on those same groups. It excludes misses and possible extra work on other instructions. The counters add overhead, so these runs contribute no timing results.

| From input to first matching guest geometry | ARM64 operations in newly combined groups | Estimated page checks avoided | Compiled region entries | Returns from compiled regions via RET |
| --- | ---: | ---: | ---: | ---: |
'''
for phase in [0,2]:
 for name,label in [('expand','Opening'),('collapse','Closing')]:
  vs=d[(name,phase)]
  assert len(vs)==3
  v=[statistics.median(c) for c in zip(*vs)]
  assert min(v[3],v[4],v[13],v[24])>0
  if phase==0:
   t+='| '+label+' | '+' | '.join(f'{v[i]/1e6:.2f} million' for i in [3,4,13,24])+' |\n'
  print(name,phase,'saved',int(v[4]),'returns',int(v[24]),'total',int(v[31]),'index',int(v[5]),'run misses %',round(v[7]/(v[7]+v[0])*100,1))
t+='''
A region entry can load several registers before the selected basic block runs. Most returns also require checking the address space and destination before jumping to the next compiled region. These are candidates for the next ARM64 profile. Region transitions are internal to the emulator and need not cross into JavaScript.
'''
Path('orbit/report.md').write_text(t)
