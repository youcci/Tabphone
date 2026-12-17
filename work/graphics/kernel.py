exec(open('mapping.py').read().split('ip=')[0])
from functools import lru_cache
f=open(image,'rb')
@lru_cache(maxsize=1)
def mappings():
 maps=[]
 for item in req('ls -p /root/System/Cryptexes/OS/System/Library/Caches/com.apple.dyld').splitlines():
  if 'dyld_shared_cache_arm64e' not in item:continue
  ino=item.split('/')[1];f.seek(pos(ino,0));head=f.read(4096);off,n=struct.unpack_from('<II',head,16)
  for i in range(n):
   addr,size,offset=struct.unpack_from('<QQQ',head,off+32*i)
   maps.append((addr,size,offset,ino))
 return maps
@lru_cache(maxsize=400)
def page(pc):
 for addr,size,offset,ino in mappings():
  if addr<=pc<addr+size:
   at=offset+pc-addr;f.seek(pos(ino,at//4096));return f.read(4096)
 raise ValueError(hex(pc))
def read(pc,n):
 return b''.join(page(p) for p in range(pc&~4095,pc+n,4096))[pc%4096:pc%4096+n]
def dis(pc,n):
 b=read(pc,n)
 insts=sp.check_output(['/opt/homebrew/opt/llvm/bin/llvm-mc','-triple=aarch64','-mattr=+v8.5a,+fullfp16,+dotprod,+bf16,+pauth','--disassemble'],input='\n'.join(' '.join(map(hex,b[i:i+4]))for i in range(0,n,4))+'\n',text=True,stderr=sp.DEVNULL).splitlines()
 for i,ins in enumerate(insts):print(hex(pc+i*4),ins.strip())
if __name__=='__main__':
 for arg in sys.argv[1:]:
  a,b=arg.split(':')
  dis(int(a,16),int(b,16))
