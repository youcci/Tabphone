from bisect import bisect_right
from struct import unpack_from
import collections,sys,re
with open('../inputs/data.img','rb') as f:
 f.seek(9772508*4096)
 d=f.read(8<<20)
assert d[:4]==b'dyld'
start,count=unpack_from('<II',d,0x1c0)
im=[]
for j in range(count):
 a,of=unpack_from('<Q16xI',d,start+32*j)
 im.append((a,d[of:of+500].split(b'\0',1)[0].decode('utf8')))
im.sort()
def image(a):
 base,name=im[bisect_right(im,(a,'\xffff'))-1]
 return name
tally=collections.Counter()
cats=collections.Counter()
for l in open(sys.argv[1],errors='replace'):
 m=re.search(r'\[ISA\] (.) pid=\w+ count=\w+ pc=(\w+)',l)
 if not m:continue
 typ=m[1]
 a=int(m[2],16)
 tally[typ,image(a)]+=1
 cats[typ]+=1
print(cats)
for k,n in tally.most_common(9):print(n,*k)
