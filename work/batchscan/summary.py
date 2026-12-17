from pathlib import Path
exec(Path('orbit/second/summary.py').read_text().split('for k,vs in sorted')[0].replace('orbit/second/sample.log','batchscan/tally.log'))
for (kind,p),vs in sorted(d.items()):
 if p!=2:continue
 print(kind,len(vs),[c[:2]for c in vs])
 assert len(vs)==2
