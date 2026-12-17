from pathlib import Path
import math
exec(Path('hinge/docs.py').read_text().split('name=sys.argv')[0])
def log(name):
 if name.endswith('-repeat'):return Path('orbit/second/'+name+'.log').read_text()
 return Path('stretch/'+name+'.log').read_text()
for name in ['thermal','secondway']:
 s=parse(name+'-strict')+parse(name+'-repeat')
 print(name,'all',cells(med(s)))
 print(name,'first',cells(med([s[0],s[3]])))
 print(name,'subsequent',cells(med([s[1],s[2],s[4],s[5]])))
 for i in [0,1]:
  vals=[v[i] for v in s]
  print(i,'median MIPS',int(median(r[6]/r[0]for r in vals)),'million instructions',median(r[6]for r in vals))
