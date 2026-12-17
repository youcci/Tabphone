from pathlib import Path
import struct,os,subprocess
disk=Path('../inputs/data.img').resolve()
with disk.open('rb') as f:
 groups=os.pread(f.fileno(),512*64,4096)
 libs=[]
 for g in range(512):
  start=g*64
  if struct.unpack_from('<H',groups,start+14)[0]==8192:continue
  block=struct.unpack_from('<I',groups,start+8)[0]
  words=os.pread(f.fileno(),8192*256,4096*block)
  offset=0
  while True:
   p=words.find(struct.pack('<I',1193892),offset)
   if p==-1:break
   offset=p+1
   if p%256!=4:continue
   if words[p-3]>>4!=8 or struct.unpack_from('<I',words,p+104)[0]!=0:continue
   libs.append(g*8192+(p-4)//256+1)
print('possible shader containers',len(libs))
assert 0<len(libs)<16
def debug(cmd):return subprocess.check_output(['/opt/homebrew/opt/e2fsprogs/sbin/debugfs','-R',cmd,str(disk)],stderr=subprocess.DEVNULL)
for row in debug('ncheck '+' '.join(str(i) for i in libs)).decode().splitlines():
 if not row.endswith('.metallib'):continue
 num,path=row.split(maxsplit=1)
 if '/root/System/' not in path: continue
 print(num,path)
 lib=debug('cat <'+num+'>')
 if b'celosia::vertexShader' in lib and b'celosia::fragmentShader' in lib:
  assert lib[:4]==b'MTLB' and len(lib)==1193892
  Path('tmp/celosia.metallib').write_bytes(lib)
  print('Verified both entries')
