use vetro_cpu::{Cpu,Memory,UserMemory,Perm};
use std::io::Write;
fn main(){
 let mut m=UserMemory::new();
 m.map(0x1000,std::fs::read("curve/inner").unwrap(),Perm::RX).unwrap();
 m.map_zeroed(0x4000,0x4000,Perm::RW);
 let mut out=std::fs::File::create("curve/expected").unwrap();
 let mut count=0;
 for b in std::fs::read("curve/fixtures").unwrap().chunks_exact(284){
    let mut c=Cpu::new();
    for (i,k) in [1,2,4,9,10,11,12,13,14,15,17,21,23,25,26,27,28,29,30,31,3].iter().enumerate(){c.v[*k]=u64::from_le_bytes(b[4+i*8..12+i*8].try_into().unwrap())as u128}
    c.x[8]=0x57f0;c.x[9]=0xffff8000;c.x[10]=0x7fff;
    c.fpsr=0x800001b;
    c.sp=0x4000;
    m.write(c.sp,&b[172..]).unwrap();
    let x=f32::from_bits(c.v[3]as u32); let y=f32::from_bits((c.v[3]>>32)as u32);
    let mut seed=0x12345678u32;
    let mut rand=||{seed=seed.wrapping_mul(1664525).wrapping_add(1013904223);(seed as f64/2147483648.-1.)as f32};
    let radius=f32::from_bits(c.v[4]as u32);
    for j in 0..44{
      let (x0,y0)=match j{0=>(x,y),1=>(x,0.),2=>(-radius,radius),3=>(0.,0.),_=>(rand()*radius*1.25,rand()*radius*1.25)};
      c.v[3]=x0.to_bits()as u128|((y0.to_bits()as u128)<<32);
      c.fpsr=0x800001b;
      c.pc=0x1000;
      c.x[2]=0x5000;
      c.x[1]=256;
      let mut code=0;
      while c.pc!=0x12ac{
       c.step(&mut m).unwrap();code+=1;
       assert!(code<=256*171);
      }
      let mut bytes=[0;1024];m.read(0x5000,&mut bytes).unwrap();
      for v in [x0.to_bits(),y0.to_bits(),c.v[3]as u32,c.fpsr]{out.write_all(&v.to_le_bytes()).unwrap()}
      out.write_all(&bytes).unwrap();
      count+=256;
    }
 }
 println!("{} original guest pixels computed",count);
}
