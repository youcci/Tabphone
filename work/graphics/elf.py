import struct
s=open('graphics/ikernel','rb').read()
for text in [b'framebuffer: swap %u names',b'SwapEnd state:',b'framebuffer: swap %u surface',b'IDFB']:
 p=s.find(text)
 print(text,hex(p+0x400000))
 for i in range(0,len(s)-4,4):
  a,b=struct.unpack_from('<II',s,i)
  if (a&0x9f000000)==0x90000000 and b&0xffc00000==0x91000000 and (b>>5)&31==a&31:
   off=(a>>29&3)+(a>>5&0x7ffff)*4
   if ((i&~4095)+off*4096+(b>>10&4095))==p:print(hex(i+0x400000))
