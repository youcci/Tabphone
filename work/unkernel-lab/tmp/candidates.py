from pathlib import Path
import sys,json
trials=list(map(json.loads,Path(sys.argv[1]).read_text().splitlines()))
def prepare(orig,updates):
 t={k:(typ,c) for k,typ,c in orig['params']}
 if len(t)!=orig['rows']:t.update({59:(52,0),60:(52,0),61:(50,0),62:(50,0)})
 for k,c in updates.items():t[k]=(t[k][0],c)
 return sorted([k,typ,c] for k,(typ,c) in t.items())
def save(rows):
 Path('tmp/rows.params').write_text(' '.join(','.join(map(str,row)) for row in rows))
base=trials[1];labels=[]
def add(updates):
 rows=prepare(base,updates)
 labels.append(json.dumps(dict(rows=len(rows),params=rows,settings=updates)))
if len(sys.argv)>2:
 save(prepare(trials[int(sys.argv[2])],{}))
else:
 for g in (0,1):
  for mode in range(0,9):
   for mask in (0,1,2,3,7,0x000b0102,0x01010101,0x01020304,0x0b0b0b0b):
    add({8:g,10:1,21:g,23:1,36:32,57:mode,59:mask})
 for slot in [28,29,47,48,49]:
  for mode in range(1,80):
   add({slot:mode})
 Path('tmp/packed-fixed.jsonl').write_text('\n'.join(labels)+'\n')
