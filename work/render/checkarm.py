from src import *
import sys,struct
sys.path.insert(0,'graphics')
from kernel import *
base=0x40080000
img=bytearray(0x70000)
def put(o,*words):struct.pack_into('<'+'I'*len(words),img,o,*(w&0xffffffff for w in words))
def adr(r,addr,pc):
 n=(addr-pc)&0x1fffff
 return 0x10000000|(n&3)<<29|(n>>2)<<5|r
put(0,0xd2a00606,0xd5181046) # mov x6,0x300000; msr cpacr_el1,x6
pc=8
for z,(name,addr) in enumerate(list(items.items())[:6]):
 off=0x2000+z*512
 size=[0xb4,0xb8,0xd8,0xdc,0x108,0x12c][z]
 img[off:off+size]=read(addr,size)
 for case in range(4):
  j=z*4+case
  prm=0x4000+j*256; dst=0x6000+j*1024;tex=0x10000
  put(pc,adr(0,prm,pc),0xd2800001|(127<<5),adr(2,dst,pc+8),0x94000000|((off-pc-12)//4))
  pc+=16
  put(prm,base+prm+128)
  edge='EDGE' in name;aff='AFFINE' in name
  start=-(1<<16) if edge else (5<<16)+11693
  step=68437 if edge else 51311
  y=(68<<16)+case*14891 if not edge else [-150000,0,0x7affff,0x810000][case]
  put(prm+52,start if case%2==0 else start+step*126,step if case%2==0 else -step,y, ([0,18165,-27398,3571][case] if aff else 0))
  put(prm+128,base+tex,0,1,0,1024,0,0,0,0x7fffff,0x7fffff)
put(pc,0x14000000)
for i in range(1024*128):img[0x10000+i]=(i*103+(i>>7)+(i>>10)*27+(i>>9))%256
sys.stdout.buffer.write(img)
