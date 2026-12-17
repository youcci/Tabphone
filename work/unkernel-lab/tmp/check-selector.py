from pathlib import Path
import json,sys,collections
path=Path(sys.argv[1])
trials=[json.loads(line) for line in path.read_text().splitlines()]
print(len(trials),collections.Counter(x['result'] for x in trials))
keys=set()
for i,t in enumerate(trials):
 if len(t['params'])<t['rows']:t['params'].extend([[59,52,0],[60,52,0],[61,50,0],[62,50,0]])
 assert len(t['params'])==t['rows']
 vals={a:c for a,b,c in t['params'] if c}
 if i<4 or t['result']!=1:print(i,vals)
 keys.update(vals)
print('active selectors',sorted(keys))
