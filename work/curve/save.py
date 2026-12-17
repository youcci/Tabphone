from pathlib import Path
import collections,json,struct
h={}
for l in Path('curve/fixture.log').read_text().splitlines():
 if not(l.startswith('TRACE ') and '[' in l):continue
 q=json.loads(l.split(' ',2)[2])
 for a,v in zip(q[::2],q[1::2]):
  tag=a>>10;i=a&1023
  h.setdefault(tag,{})[i]=v
rs=[1,2,4,9,10,11,12,13,14,15,17,21,23,25,26,27,28,29,30,31,3]
def fmt(u):return round(struct.unpack('<f',struct.pack('<I',u))[0],6)
out=bytearray()
for no,v in enumerate(h.values()):
 if 110 not in v:continue
 v=collections.defaultdict(int,v)
 r=v[0];b=struct.pack('<65I',*[v[j+1]for j in range(65)])
 raw=b[:160]+b[252:]
 fr=bytearray(112)
 fr[4:56]=b[160:212];fr[60:80]=b[212:232];fr[84:104]=b[232:252]
 out+=struct.pack('<I',r)+raw+fr
 if no<1:
  print(r, [hex(v[j])for j in (108,109,110)])
  for i,key in enumerate(rs):
   w=struct.unpack_from('<II',raw,i*8)
   print(key,*map(hex,w),*map(fmt,w))
  print([(j,fmt(struct.unpack_from('<I',fr,j)[0])) for j in range(4,104,4)])
print(len(h),'shapes',len(out)//284,'complete')
Path('curve/fixtures').write_bytes(out)
