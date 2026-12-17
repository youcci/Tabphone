from pathlib import Path
src=Path('span/finish.py').read_text()
a=src.index("rows=results")
b=src.index("end2=s.index(")
mid=src[a:b].replace('relay','folio').replace('span/folio-resave','cadence2/folio-resave').replace('### Repeated comparison on the settled checkpoint','### Checkpoint training on four cores').replace('A [separate comparison](#checkpoint-training-on-four-cores) tested hints from all four workers while keeping the saved system and browser build fixed.', 'The [ARM64 comparison](#arm64-region-discovery) measures both the cost of finding code to translate and the full interaction time.')
mid=mid.replace("table=", "actions=").replace("table+=","actions+=").replace("{table}","{actions}")
top=r'''from pathlib import Path
import math,sys,re,json
exec(Path('dispatch/pairs.py').read_text().split('def write_pairs')[0].replace("['pairone','pairtwo']","['baseone','basetwo']"))
from statistics import median
s=Path('cadence2/previous.md').read_text()
def paragraph(prefix,body):
 global s
 a=s.index(prefix);b=s.index('\n\n',a)
 s=s[:a]+body+s[b:]
controls=runs('relay')
'''
Path('cadence2/finish.py').write_text(top+mid)
for f in ('app','cadence2'):
 p=Path(f)/'check-regions.mjs'
 p.write_text(p.read_text().replace('Fresh ARM64 code on each pass through a compact graph of branches.', 'Each sample starts with a fresh JIT and traverses a branch graph three times.'))
