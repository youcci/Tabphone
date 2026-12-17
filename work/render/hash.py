from src import *
import sys
sys.path.insert(0,'graphics')
from kernel import *
for (name,addr),end in zip(items.items(),[0x18459b7f0,0x18459b8a8,0x1845a06f8,0x1845a07d4,0x18459b9b0,0x1845a0900,0x247a7e528]):
 buf=read(addr,end-addr);v=0xcbf29ce484222325
 for (w,) in struct.iter_unpack('<I',buf):v=((v^w)*0x100000001b3)&((1<<64)-1)
 print(f'{name} => (0x{len(buf):x}, 0x{v:016x}),',hex(w))
v=0xcbf29ce484222325
for (w,) in struct.iter_unpack('<I',read(0x247d1c4f0,2048)):v=((v^w)*0x100000001b3)&((1<<64)-1)
print(hex(v))
