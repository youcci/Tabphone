import sys
sys.path.insert(0,'graphics')
from kernel import *
a,b=0x184598ef4,0x1845991a4
data=read(a,b-a)
h=0xcbf29ce484222325
for w, in struct.iter_unpack('<I',data):h=(h^w)*0x100000001b3&((1<<64)-1)
print(hex(h),hex(len(data)))
open('curve/inner','wb').write(data[4:])
