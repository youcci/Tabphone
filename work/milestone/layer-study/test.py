from classes import *
print(hex(origin),len(methods), list(named.values())[:10])
for c in ptrs('__objc_classlist'):
 ro=pointer(c+32)&~7
 cl=cstr(pointer(ro+24))
 if cl!='CALayer':continue
 l=pointer(ro+32)&~1
 hexd(l,10)
 for j in range(unpack(l+4,'I')[0]):
  at=l+8+8*j
  x,=unpack(at,'q')
  print(hex(x>>16),hex(at+(x>>16)),hex(x&65535))
  hexd(at+(x>>16),2)
