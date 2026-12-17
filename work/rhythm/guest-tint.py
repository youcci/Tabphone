import sys
sys.path.insert(0,'graphics')
from kernel import *
base=0x40080000
off=0x1760
orig=0x1845b3760
img=bytearray(0x155000)
def put(o,*words):struct.pack_into('<'+'I'*len(words),img,o,*(w&0xffffffff for w in words))
def adr(r,addr,pc):
 n=(addr-pc)&0x1fffff
 return 0x10000000|(n&3)<<29|(n>>2)<<5|r
put(0,0xd2a00606,0xd5181046,0xd5033fdf)
img[off:off+0x12c]=read(orig,0x12c)
for addr,n in [(0x1846fe8a0,4),(0x1846fc8f8,8)]:
 loc=off+addr-orig
 img[loc:loc+n]=read(addr,n)
cases=sp.check_output(['rhythm/guest-tint'])
pos=0; pc=12; cursor=0x4000
result=bytearray()
while pos<len(cases):
 n=struct.unpack_from('<I',cases,pos)[0];pos+=4
 src=cursor+80;dst=src
 assert dst<0x100000
 put(pc,adr(0,dst,pc),adr(1,src,pc+4),0xd2800002|(n<<5),adr(3,cursor,pc+12),0x94000000|((off-pc-16)//4))
 pc+=20
 img[cursor:dst+4*n]=cases[pos:pos+4*n+80];pos+=4*n+80
 result.extend(struct.pack('<II',dst,n)+cases[pos:pos+4*n]);pos+=4*n
 cursor=(dst+4*n+15)&~15
put(pc,0x14000000)
sys.stdout.buffer.write(img+result)
