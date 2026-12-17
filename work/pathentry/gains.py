from pathlib import Path
exec(Path('orbit/second/summary.py').read_text().split('for k,vs in sorted')[0].replace('orbit/second/sample.log','pathentry/tally.log'))
for (kind,p),vs in sorted(d.items()):
 if p==1:continue
 hits,miss=[sum(c) for c in list(zip(*vs))[:2]]
 total=hits+miss
 print(kind,p,len(vs),hits,miss,round(100*hits/max(1,total),2),'%',round(hits*.7/(len(vs)*1048576),3),'ms')
