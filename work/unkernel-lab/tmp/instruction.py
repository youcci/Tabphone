import os,subprocess,re,sys,struct
fs=open('../inputs/data.img','rb')
def debug(s):return subprocess.check_output(['/opt/homebrew/opt/e2fsprogs/sbin/debugfs','-R',s,fs.name],stderr=subprocess.DEVNULL).decode()
def read(i,off):
 b=int(debug(f'bmap <{i}> {off//4096}').strip())
 fs.seek(b*4096)
 return fs.read(4096)
dirs=debug("ls -l /root/System/Cryptexes/OS/System/Library/Caches/com.apple.dyld")
for inode,name in re.findall(r' +(\d+) +100755 .* (dyld_shared_cache_arm64e\S*)',dirs):
 head=read(inode,0)
 if not head.startswith(b'dyld'):continue
 pos,n=struct.unpack_from('<II',head,16)
 for j in range(n):
  a,l,ofs=struct.unpack_from('<QQQ',head,pos+j*32)
  for pc in map(lambda s:int(s,16),sys.argv[1:]):
   if a<=pc<a+l:
    k=ofs+pc-a
    word=read(inode,k)[k%4096:k%4096+4]
    print(hex(pc),word.hex(),subprocess.check_output(['/opt/homebrew/opt/llvm/bin/llvm-mc','-triple=aarch64','-mattr=+fullfp16,+dotprod,+v8.5a','-disassemble'],input=' '.join(map(hex,word)).encode()).decode().strip())
