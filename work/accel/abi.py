import subprocess as sp,struct
b=sp.check_output(['/opt/homebrew/opt/e2fsprogs/sbin/debugfs','-R','cat /usr/local/bin/ikernel','inputs/rootfs.img'],stderr=sp.DEVNULL)
def dis(pc,n):
 s=b[pc-0x400000:pc-0x400000+n]
 x=sp.check_output(['/opt/homebrew/opt/llvm/bin/llvm-mc','-triple=aarch64','-mattr=+v8.5a,+pauth','--disassemble'],input='\n'.join(' '.join(map(hex,s[i:i+4]))for i in range(0,n,4))+'\n',text=True,stderr=sp.DEVNULL).splitlines()
 for i,l in enumerate(x[1:]):print(hex(pc+i*4),l.strip())
def fnv(start,end):
 h=0xcbf29ce484222325
 for v in b[start-0x400000:end-0x400000]:h=((h^v)*0x100000001b3)&((1<<64)-1)
 return hex(h)
if __name__=='__main__':
 import sys
 for p in sys.argv[1:]:
  a,n=p.split(':')
  dis(int(a,16),int(n,16))
 if len(sys.argv)==1:
  print(b[0:4],len(b))
  for i in range(0,len(b)-4,4):
   w=struct.unpack_from('<I',b,i)[0]
   if (w>>5)&65535 in (0x6575,0x7073,0x6d65,0x736f,0x9ac0) and (w&0x1f800000)==0x12800000:print(hex(i+0x400000),hex(w))
