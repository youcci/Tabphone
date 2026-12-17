from pathlib import Path
import math
exec(Path('orbit/second/study.py').read_text().split("for name in ['thermal'")[0])
def results(name):
 rows=parse(name+'-strict')+parse(name+'-repeat')
 m=med(rows)
 print(name, cells(m))
 print('passing',sum(f[1]>=60 and f[2]<=25 for row in rows for f in row),'max gap',max(f[2] for row in rows for f in row))
 return rows,m
rows,m=results('secondway')
print('all durations',[(r[0][0],r[1][0]) for r in rows])
