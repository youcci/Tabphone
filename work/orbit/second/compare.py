from pathlib import Path
import math
exec(Path('orbit/second/study.py').read_text().split("for name in ['thermal'")[0])
text='''### Repeated comparison on the settled checkpoint

Two fresh Chromium sessions per build each ran three round trips with the same strict checks. The second comparison reversed the order of the two builds. Each row gives the median of the six actions in each direction, including the first after each restore.

| Cache lookup | Clock | Home | Opening response | Closing response | Opening FPS | Closing FPS | Opening gap | Closing gap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
'''
for name,desc in [('thermal','One entry per group'),('secondway','Both entries available')]:
 rows=parse(name+'-strict')+parse(name+'-repeat')
 text+=f'| {desc} | {cells(med(rows))} |\n'
print(text)
Path('orbit/second/comparison.md').write_text(text)
