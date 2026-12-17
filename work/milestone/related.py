from mod import *
b,d,l=records('ms-mod')
by=collections.defaultdict(dict)
for k,vs in d.items():
 if k not in b:continue
 v=b[k]
 by[k[0],v[4],vs[0][0]>30000][key(vs[0][1])]=vs
for (a,x,sw),ds in by.items():
 if not (753 in ds or (604 in ds and any(200<=abs(raw(v)[2])<=214 for t,v in ds.get(84,[])))):continue
 print('SW' if sw else 'LA',hex(x),len(l[a,x]),','.join(str(v[9])for t,v in l[a,x])[:12])
 for id in (604,84,753,166,573):
  if id not in ds:continue
  print(id, ' '.join(f'{t//100}:'+','.join(str(round(i,2))for i in (raw(v)[:2] if id==604 else raw(v)[2:4] if id==84 else raw(v)[:1]))for t,v in ds[id]))
