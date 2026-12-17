from pathlib import Path
src=Path('orbit/second/summary.py').read_text().split('for k,vs in sorted')[0].replace('orbit/second/sample.log','relay/sample.log').replace('i+32*j','i+64*j').replace('range(32)','range(64)')
exec(src)
for (kind,p),vs in sorted(d.items()):
 if p==1:continue
 v=[statistics.median(c)for c in zip(*vs)]
 print(kind,p,len(vs),'M', [round(v[i]*1e-6,1)for i in [0,1,32,33]])
 print(' '.join(f'{r}={v[r]*1e-6:.2f}+{v[32+r]*1e-6:.2f}' for r in sorted(range(2,32),key=lambda i:-v[i]-v[32+i])[:12]))
