from pathlib import Path
src=Path('orbit/second/summary.py').read_text().split('for k,vs in sorted')[0].replace('orbit/second/sample.log','lookup/profile.log')
exec(src)
for (kind,p),vs in sorted(d.items()):
 if p==1:continue
 v=[statistics.median(c)/1e6 for c in zip(*vs)]
 print(kind,p,len(vs),'M', [round(v[i],1)for i in [27,28,29,31]])
 print(' '.join(f'{k}={v[i]:.2f}/{v[i+1]:.2f}/{v[i+2]:.2f}' for k,i in zip('load0 load1 store0 store1 ldp stp ldq stq user'.split(),range(0,27,3))))
