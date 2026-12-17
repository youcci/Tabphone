from pathlib import Path
import json
d=[]
for l in Path('chron/early.log').read_text().splitlines():
 if not l.startswith('TRACE '):continue
 t,g,s,k,*args=json.loads(l[6:])
 if k=='start':
  t0=t
  active=True
  ids={}
  d.append((args[0],[]))
 if active:
  if k=='pose':
   scale,id,x,y,w,h=args
   if scale>.9999:continue
   ids.setdefault(id,len(ids))
  if k in ['motion','props','pose']:d[-1][1].append((round(t-t0),k,args))
  if k=='motion':active=False
for a,events in d:
 ids={}
 for t,k,args in events:
  if k=='pose':ids.setdefault(args[1],len(ids))
 print(a,len(ids))
 for t,k,args in events:
  if k=='props':
   for which,id,*rest in args[0]:
    if id in ids:print(' ',t,'prop',which,ids[id],rest)
  if k=='pose':print(' ',t,'pose',ids[args[1]],*(round(x,3)for x in args[:1]+args[2:]))
  if k=='motion':print(' ',t,k)
