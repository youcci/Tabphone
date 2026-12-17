from maps import *
for k,rows in report.parse('chron/profile.log').items():
 h=sum(rows,collections.Counter())
 who=[0x55435,0x425ac][k[1]]
 total=sum(v for (u,p),v in h.items()if u==who)
 c=collections.Counter()
 units=collections.Counter()
 for (u,p),v in h.items():
  if u==who:
   c[p]+=v;units[lib(p)]+=v
 print(k,total,[(l,round(v*100/total,1))for l,v in units.most_common(7)])
 print([(hex(pc),round(v*100/total,2))for pc,v in c.most_common(12)])
