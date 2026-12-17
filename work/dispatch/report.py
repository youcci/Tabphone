from pathlib import Path
exec(Path('orbit/second/summary.py').read_text().split('for k,vs in sorted')[0].replace('orbit/second/sample.log','dispatch/tally.log'))
for (kind,p),vs in sorted(d.items()):
 print(kind,p,len(vs),[round(statistics.median(col)/1000,1) for col in zip(*vs)])
