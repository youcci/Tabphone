from pathlib import Path
from statistics import median
import collections
data=collections.defaultdict(list)
for row in Path('smooth/micro.log').read_text().splitlines():
 if not row.startswith('stretch/'):continue
 name,layout,kind,*tail=row.split()
 data[name[8:-5],layout,kind].append(float(tail[-2]))
for build in sorted(set(k[0]for k in data)):
 print(build,[[median(data[build,path,op])for op in ['scalar','pair','vector']]for path in ['direct','conflicting']])
