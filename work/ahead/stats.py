from report import *
for k,rows in parse('ahead/profile.log').items():
 print(k)
 h=sum(rows,collections.Counter())
 who=[0x55435,0x425ac][k[1]]
 total=sum(v for (u,p),v in h.items()if u==who)
 for start,end in [(0x188000800,0x1880008d0),(0x1845b331c,0x1845b3364),(0x1845b342c,0x1845b3484)]:
  print(total,100*sum(v for (u,p),v in h.items()if u==who and start<=p<end)/total)
