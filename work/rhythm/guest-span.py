import sys,struct
sys.path.insert(0,'graphics')
from kernel import *
base=0x40080000
orig=0x184565000
img=bytearray(0x1a0000)
def put(o,*words):struct.pack_into('<'+'I'*len(words),img,o,*(w&0xffffffff for w in words))
def adr(r,addr,pc):
 n=(addr-pc)&0x1fffff
 return 0x10000000|(n&3)<<29|(n>>2)<<5|r
def fl(x):return struct.unpack('<f',struct.pack('<f',x))[0]
def byte(h):
 e=(h>>10)&31;m=h&1023
 bits=((e+112 if e else 0)<<23)|(m<<13)|(m<<3)|(m>>7)|((h&32768)<<16)
 v=min(1.,max(0.,struct.unpack('<f',struct.pack('<I',bits))[0]))
 return int(fl(v*255.+0.5))
for addr,size in [(0x1845a32c8,0x134),(0x1845ba5c8,0xf4),(0x1845655cc,0x50),(0x1846fcfd8,8)]:
 loc=addr-orig
 img[loc:loc+size]=read(addr,size)
def mov(r,n):return 0xd2800000|(n<<5)|r
src=0x10000;dst=0x60000;stack=0x44000
halves=[i for i in range(65536) if (i&0x7c00)!=0x7c00]
n=len(halves)//4
struct.pack_into('<'+'H'*len(halves),img,src,*halves)
expected=bytes(byte(halves[i+j]) for i in range(0,len(halves),4)for j in [2,1,0,3])
put(0,0xd2a00606,0xd5181046,0xd5033fdf,adr(15,stack,12),0x910001ff,adr(19,dst,20),mov(20,n),mov(25,32768),mov(27,32768),0x14000000|((0x1845a32c8-orig-36)//4))
put(0x1845a33fc-orig,0x14000000)
put(stack,65536,32767,n*65536-32769,0,65535,n*65536-1,n*8,0,base+src,0)
sys.stdout.buffer.write(img+struct.pack('<II',dst,n)+expected)
