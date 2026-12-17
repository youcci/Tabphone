from methods import *
for name in ['libobjc.A.dylib','CoreFoundation','libsystem_malloc.dylib','libsystem_platform.dylib']:
 try:d=db(name)
 except Exception:continue
 print(name)
 c=collections.Counter()
 for (action,phase),rows in report.parse('ahead/profile.log').items():
  h=sum(rows,collections.Counter())
  for (u,p),v in h.items():
   if u!=[0x55435,0x425ac][phase] or lib(p)!=name:continue
   c[d['entry'](p)]+=v
 print([(hex(pc),d['finish'](pc)-pc,v)for pc,v in c.most_common(9)])
