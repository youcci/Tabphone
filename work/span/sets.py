from pathlib import Path
import struct,json
def decode(b):
 assert len(b)%9==0
 return set(struct.iter_unpack('<QB',b))
with open('checkpoints/Settled.tps','rb') as f:
 n=json.loads(f.read(4096).split(b'\x00')[0])['hints']
 f.seek(-n,2);old=decode(f.read())
main=decode(Path('span/main.private').read_bytes())
full=decode(Path('span/full.private').read_bytes())
assert main<=full
for tag,data in [('old',old),('main',main),('full',full),('secondary only',full-main),('added',full-old),('omitted',old-full),('union',old|full)]:
 print(tag,len(data),'lower',sum(x<1<<63 for x,_ in data))
def write(tag,keys):
 keys=sorted(keys)
 count=len(keys)
 if count>131072:keys=[keys[i*count//131072] for i in range(131072)]
 out=Path('span/'+tag+'.private')
 with open(out,'wb') as f:
  f.write(b''.join(struct.pack('<QB',*k) for k in keys))
 out.chmod(0o600)
write('mcut',main)
write('fcut',full)
write('join',old|full)
