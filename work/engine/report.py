from pathlib import Path
import re,sys,statistics
for name in sys.argv[1:]:
 path=Path(f'milestone/{name}.log')
 if not path.exists():continue
 data=path.read_text().splitlines()
 a=' '.join(s.split()[0]+' '+s.split()[4] for s in data if 'frame candidate' in s)
 rates=[int(l.split()[3]) for l in data if l.startswith('MET ')][1:]
 last=next((l.split()[2] for l in data if 'Launch 1' in l),None)
 print(name,a,len(rates),statistics.median(rates) if rates else None)
