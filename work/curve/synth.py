from pathlib import Path
import struct
data=Path("curve/fixtures").read_bytes()[:284]
def make(s,off,w0,w1,x,y,p,q,step):
 b=bytearray(data)
 def pack(idx,v):struct.pack_into("<f",b,idx,v)
 for idx,v in [(20,s),(24,s),(84,off),(88,off),(164,x),(168,y)]:pack(idx,v)
 for idx,v in [(4,1/s),(8,1/off),(12,1/off),(48,p),(52,p),(60,w0),(64,off),(84,w1),(96,step)]:pack(172+idx,v)
 return b
Path('curve/synthetic').write_bytes(b''.join(make(32,16,w0,w1,-31.25,28.125,p,0,0.25)for w0,w1,p in [(0,0,16),(1,1,7),(0.5,1,10)]))
