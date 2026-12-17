import sys
sys.path.insert(0,'graphics')
from kernel import *
for name,a,n in [('modulate',0x1845b32f4,0x70),('mix',0x1845b3424,0x60)]:
 data=read(a,n)
 h=0xcbf29ce484222325
 for w, in struct.iter_unpack('<I',data):h=(h^w)*0x100000001b3&((1<<64)-1)
 print(name,hex(h))
 open('ahead/'+name,'wb').write(data[4:])
