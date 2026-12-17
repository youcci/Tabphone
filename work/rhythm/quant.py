import sys,struct
sys.path.insert(0,'graphics')
from kernel import *
for a,n in [(0x1845a3258,0x1e0),(0x1845ba5c8,0xf4),(0x1845655cc,0x50),(0x1845ba000+1318912+4056,8)]:
 b=read(a,n)
 h=0xcbf29ce484222325
 for w, in struct.iter_unpack('<I',b):h=((h^w)*0x100000001b3)&0xffffffffffffffff
 print(hex(a),hex(n),hex(h),b.hex() if n==8 else '')
def fl(x):return struct.unpack('<f',struct.pack('<f',x))[0]
diff=[]
for h in range(0x7c00):
 e=h>>10;m=h&1023
 bits=((e+112 if e else 0)<<23)|(m<<13)|(m<<3)|(m>>7)
 v=min(1.,struct.unpack('<f',struct.pack('<I',bits))[0])
 exact=int(fl(v*255.+0.5))
 d=38-e
 mant=bits&0x7fffff|0x800000
 simple=min(255,((mant*255>>(d-1))+1)>>1)
 if simple!=exact:diff.append((h,simple,exact))
print(len(diff),diff[:10])
