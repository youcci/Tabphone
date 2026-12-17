import json,sys
from pathlib import Path
src=Path('rhythm/'+sys.argv[1]+'.log').read_text()
for l in src.splitlines():
 if not l.startswith('TIMELINE '):continue
 _,kind,d=l.split(' ',2);d=json.loads(d)
 print(kind,'frames',len(d['frameTimes']),'events')
 events=d['timeline']
 print(' '.join(str(t)+'/'+(mode or k[0])+(':'+str(args[3])if len(args)>=4 else '')for t,k,mode,*args in events))
