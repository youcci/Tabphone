from pathlib import Path
import struct
# Build the harness as data for the local Vetro test VM.
# Use an identity-mapped, isolated virtual machine with no disks.
def adr(reg,off):
 assert off%4==0
 return 0x10000000|((off//4)<<5)|reg
w=[adr(16,2048),adr(17,4096-4),0x9100023f,adr(20,8192-12),0x528afe08,0x128fffe9,0x528fffea]
assert (w[4]>>5)&65535==0x57f0 and (w[5]>>5)&65535==32767
w+=[0xd2a00600,0xd5181040,0xd5033fdf]
for i,k in enumerate([1,2,4,9,10,11,12,13,14,15,17,21,23,25,26,27,28,29,30,31]):w.append(0xfd400000|(i<<10)|(16<<5)|k)
w+=[adr(21,6144-len(w)*4),0x5280200f]
entry=len(w)
w+=[0x52802001,0xaa1403e2,0xfc4086a3] # mov w1,#256; mov x2,x20; ldr d3,[x21],#8
w+=list(struct.unpack('<171I',Path('curve/inner').read_bytes()))
w+=[0x91000000|(1024<<10)|(20<<5)|20,0x710005ef]
w+=[0x54000001|(((entry-len(w))&0x7ffff)<<5)]
w+=[0x14000000|((-len(w))&0x3ffffff)]
assert len(w)==entry+178
print('steps',entry+256*(171*256+6)+1,'entry',entry)
src=Path('curve/synthetic').read_bytes()[284:568]
out=bytearray(8192)
out[:len(w)*4]=struct.pack('<%dI'%len(w),*w)
out[2048:2208]=src[4:164]
out[4096:4208]=src[172:]
for i in range(256):struct.pack_into('<ff',out,6144+8*i,-31.25,-31.875+0.25*i)
Path('curve/program').write_bytes(out)
