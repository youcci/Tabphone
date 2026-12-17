import os,subprocess as sp,sys,struct
image='inputs/data.img'
debug='/opt/homebrew/opt/e2fsprogs/sbin/debugfs'
def req(cmd):return sp.check_output([debug,'-R',cmd,image],text=True,stderr=sp.DEVNULL)
def pos(ino,num):return int(req(f'bmap <{ino}> {num}').strip())*4096
ip=[int(i,16) for i in sys.argv[1:]]
with open(image,'rb') as f:
 for item in req('ls -p /root/System/Cryptexes/OS/System/Library/Caches/com.apple.dyld').splitlines():
  if 'dyld_shared_cache_arm64e' not in item:continue
  ino=item.split('/')[1];f.seek(pos(ino,0));head=f.read(4096);off,n=struct.unpack_from('<II',head,16)
  for i in range(n):
   addr,size,offset=struct.unpack_from('<QQQ',head,off+32*i)
   for pc in ip:
    if addr<=pc<addr+size:
     at=offset+pc-addr;f.seek(pos(ino,at//4096)+at%4096);b=f.read(4);print(hex(pc),item.split('/')[5],hex(int.from_bytes(b,'little')))
     sp.run(['/opt/homebrew/opt/llvm/bin/llvm-mc','-triple=aarch64','-mattr=+v8.5a,+fullfp16,+dotprod,+bf16','--disassemble'],input=' '.join(map(hex,b))+'\n',text=True)
