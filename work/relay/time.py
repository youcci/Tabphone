from pathlib import Path
import collections,statistics
d=collections.defaultdict(list)
for l in Path('relay/trials.log').read_text().splitlines():
 if not l.startswith("stretch/"):continue
 name,kind,*a=l.split()
 d[(name[8:-5],kind)].append(float(a[-2]))
for key,v in d.items():print(*key,statistics.median(v),v)
