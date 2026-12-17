from pathlib import Path
import struct
def adr(r,off):return 0x10000000|((off//4)<<5)|r
w=[adr(16,2048),adr(17,4096-4),0x9100023f,adr(0,8192-12),adr(1,8192+262144-16),adr(2,8192+524288-20),adr(4,3072-24),0x128fffe8,0x528fffe9]
w+=[0xd2a00605,0xd5181045,0xd5033fdf]
for i,k in enumerate([0,1,2,3,4,5,6,7,16,17,18]):w.append(0xfd400000|(i<<10)|(16<<5)|k)
w+=[0xd2a00023]
entry=len(w)
w+=list(struct.unpack('<83I',Path('smooth/inner').read_bytes()))
w+=[0x14000000|((-len(w))&0x3ffffff)]
steps=entry+83*65536+1
out=bytearray(8192+262144*3)
out[:len(w)*4]=struct.pack('<%dI'%len(w),*w)
out[2048:2048+8*11]=struct.pack('<11Q',0x2008,0x2008200820082008,0x3800,0xb800,0x3c00,0,0x57f0,0x57f057f057f057f0,0,0xd800d800,0x57f057f0)
struct.pack_into('<f',out,3072,12.)
for j,(a,b,_,_) in enumerate(struct.iter_unpack('<4I',Path('smooth/expected').read_bytes()[1048576:2097152])):
 struct.pack_into('<I',out,8192+262144+4*j,a)
 struct.pack_into('<I',out,8192+524288+4*j,b)
Path('smooth/program').write_bytes(out)
s=Path('curve/grid.mjs').read_text().replace('curve/program','smooth/program').replace('curve/parity/target/wasm32-unknown-unknown/release/curveparity','smooth/oracle/target/wasm32-unknown-unknown/release/smoothparity').replace('11208225',str(steps)).replace('351744','524288').replace('fresh and cached parity','ARM64 merge parity')
Path('smooth/grid.mjs').write_text(s)
