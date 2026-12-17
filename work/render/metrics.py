from pathlib import Path
import re,statistics
for prefix in ['precomp','renderjit','rowjit']:
 rows=[]
 for f in sorted(Path('render').glob(prefix+'?.log')):
  data=f.read_text()
  stats=re.findall(r'candidate after (\d+\.\d+) s',data)
  times=re.findall(r'(\d+) SwapEnd frames, worker post through GPU completion in ms, median (\S+) p95 (\S+)',data)
  print(f.stem,stats,times)
  if len(stats)==2 and times: rows.append([*map(float,stats),sum(map(float,stats))])
 if rows:print('medians',[round(statistics.median(col),3) for col in zip(*rows)])
