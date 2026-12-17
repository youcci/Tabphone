use vetro_cpu::{Cpu,Memory,UserMemory,Perm};
use std::io::Write;
fn main(){
 let mut m=UserMemory::new();
 m.map(0x1000,std::fs::read("smooth/inner").unwrap(),Perm::RX).unwrap();
 m.map_zeroed(0x4000,0x4000,Perm::RW);
 let mut out=std::io::BufWriter::new(std::fs::File::create("smooth/expected").unwrap());
 let mut c=Cpu::new();
 for (i,k) in [0,1,2,3,4,5,6,7,16,17,18].iter().enumerate(){c.v[*k]=[0x2008,0x2008200820082008,0x3800,0xb800,0x3c00,0,0x57f0,0x57f057f057f057f0,0,0xd800d800,0x57f057f0][i]}
 c.x[8]=0xffff8000;c.x[9]=0x7fff;
 c.sp=0x4000;c.x[4]=0x4100;
 m.write(0x4100,&12f32.to_le_bytes()).unwrap();
 let mut seed=0x12345678u32;
 let mut rand=||{seed=seed.wrapping_mul(1664525).wrapping_add(1013904223);seed};
 let mut of=0u32;
 for j in 0..524288u32 {
    let a=(rand()&0xffff0000)|(j&65535);
    let b=rand();
    let (a,b)=match j>>16 {
      0=>(a,b),
      1=>(a,(b&0xffff0000)|((j+b%3073-1536)&65535)),
      2=>(a,a),
      3=>(a,(a&0xffff0000)|((j+1)&65535)),
      4=>(0x7f000000|(j&65535),0x7f000000|(j&65535)),
      5=>(0x7fff8000|((j&255)<<16),0x7f007fff|((j&65280)<<8)),
      _=>(a&0xffff03ff,b&0xffff03ff)
    };
    c.x[0]=0x5000;c.x[1]=0x5000;c.x[2]=0x6000;c.x[3]=1;
    c.fpsr=0x800001b;c.pc=0x1000;
    m.write(0x5000,&a.to_le_bytes()).unwrap();
    m.write(0x6000,&b.to_le_bytes()).unwrap();
    for _ in 0..83 {c.step(&mut m).unwrap();}
    assert_eq!(c.pc,0x114c);
    let mut bytes=[0;4];m.read(0x5000,&mut bytes).unwrap();
    if c.fpsr&4!=0 {of+=1;}
    for v in [a,b,u32::from_le_bytes(bytes),c.fpsr]{out.write_all(&v.to_le_bytes()).unwrap()}
 }
 println!("{} original guest pixels computed, {} overflows",524288,of);
}
