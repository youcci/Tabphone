from pathlib import Path
src=Path('orbit/second/summary.py').read_text().split('for k,vs in sorted')[0].replace('orbit/second/sample.log','pathopt/trim-sample.log')
exec(src)
for (kind,phase),vs in sorted(d.items()):
 if phase==1:continue
 v=[statistics.median(c) for c in zip(*vs)]
 print(kind,phase,len(vs),'M', [round(n/1e6,2)for n in v[:14]],'savings %',[round(statistics.median(100*(1-(row[i+2]+row[i+4])/row[i]) for row in vs),2)for i in range(2)])
