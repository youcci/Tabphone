from pathlib import Path
import json,sys,collections
rows=[json.loads(line) for line in Path('tmp/next-'+sys.argv[1]+'/schedule.jsonl').read_text().splitlines() if line.endswith('}')]
threads=collections.defaultdict(list);n=0;bad=0;skips=0
for r in rows:
 if 'error' in r:print('err',r);continue
 if r['first']!=n:skips+=1
 for stamp,tag,slot in r['events']:
  threads[(tag&15,slot)].append((stamp/1e6,(tag>>4)&15,(tag>>8)&255,tag>>16))
  n+=1
print(len(rows),n,'skips',skips,'pending',sum(r.get('unpublished',0) for r in rows))
for (who,slot),t in sorted(threads.items()):
 order=collections.Counter();neg=collections.Counter();gaps=collections.Counter();sleep=collections.Counter();last=0;a=0;w=collections.Counter();src=0
 for stamp,b,attr,cpu in t:
  if b==5:src=attr;continue
  if b==4 and a==3:w[src]+=stamp-last
  if b==3:sleep[attr]+=1
  if a:
   order[(a,b)]+=1
   if last>stamp:neg[(a,b)]+=1
   gaps[a]+=stamp-last
  last=stamp;a=b
 print(who,slot,len(t),round(t[0][0]),round(t[-1][0]),order.most_common(9),dict(neg),{k:round(v) for k,v in gaps.items()},sleep.most_common(4),{k:round(v) for k,v in w.items()})
