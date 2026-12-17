from pathlib import Path
import struct,random
r=random.Random(2468)
n=65536
for mode in ['modulate','mix']:
 w=[]
 def adr(reg,off):
  v=off-4*len(w)
  assert 0<v<1048576 and v%4==0
  w.append(0x10000000|((v//4)<<5)|reg)
 adr(0,8192)
 adr(1,8192+n*4)
 if mode=='mix':
  adr(2,8192+2*n*4)
  adr(3,8192+3*n*4)
  w+=[0xd2a00024]
  lead,body=1,21
 else:
  w+=[0x52800002|(0xf2f2<<5),0x72a00002|(0xf2e6<<5),0xd2a00023]
  lead,body=9,17
 steps=len(w)+lead+body*n+1
 code=Path('ahead/'+mode).read_bytes()[:-4]
 w+=list(struct.unpack('<%dI'%(lead+body),code))
 w+=[0x14000000|((-len(w))&0x3ffffff)]
 pgm=bytearray(8192+n*4)+r.randbytes(n*12)
 pgm[:len(w)*4]=struct.pack('<%dI'%len(w),*w)
 Path('ahead/'+mode+'.bin').write_bytes(pgm)
 s=Path('smooth/grid.mjs').read_text().replace('smooth/program','ahead/'+mode+'.bin').replace('smooth/oracle/target/wasm32-unknown-unknown/release/smoothparity.wasm','Vetro/target/pixel-tests/target/wasm32-unknown-unknown/release/verify_pixels.wasm')
 s=s.replace('const ptr=opt.allocate();','''const ptr=opt.memory.grow(16)*65536;
      const inputs=Uint8Array.fromBase64(prog).subarray(8192+262144);
      const dst=new Uint8Array(opt.memory.buffer,ptr,inputs.length);
      dst.set(inputs);''').replace('5439513',str(steps)).replace('const check=opt.verify();',f"const check='{mode}';").replace("if(check!==524288)throw Error('ARM64 merge parity');","")
 s=s.replace('const t=performance.now();opt.grid(ptr);',"""const t=performance.now();
          for(let k=0;k<64;k++){
             dst.set(inputs.subarray(0,262144));
             opt.colors(ptr,65536,0xf2e6f2f2,"""+str(int(mode=='mix'))+""");
          }""").replace('sets[1].push(performance.now()-t);','sets[1].push((performance.now()-t)/64);')
 Path('ahead/'+mode+'.mjs').write_text(s)
