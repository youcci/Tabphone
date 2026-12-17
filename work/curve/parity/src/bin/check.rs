#[path="../../../shape.rs"]
mod shape;
use vetro_cpu::Cpu;
fn main(){
 let raster=shape::Raster::default();
 let mut count=0;let mut fail=0;let mut reject=0;
 let expect=std::fs::read("curve/expected").unwrap();
 for (i,b) in std::fs::read("curve/fixtures").unwrap().chunks_exact(284).enumerate(){
    let mut c=Cpu::new();
    for (i,k) in [1,2,4,9,10,11,12,13,14,15,17,21,23,25,26,27,28,29,30,31,3].iter().enumerate(){c.v[*k]=u64::from_le_bytes(b[4+i*8..12+i*8].try_into().unwrap())as u128}
    c.x[8]=0x57f0;c.x[9]=0xffff8000;c.x[10]=0x7fff;
    c.fpsr=0x800001b;
    let shape=shape::Shape::from_guest(&c,b[172..276].try_into().unwrap()).unwrap_or_else(||panic!("fixture {}",i));
    let mut failed=0;
    for j in 0..44{
      let off=(44*i+j)*1040;
      let e=&expect[off..off+1040];
      let f=|i:usize|f32::from_le_bytes(e[i..i+4].try_into().unwrap());
      let mut x=f(0);let y=f(4);
      let mut pixels=[0;1024];
      if let Some(end)=raster.draw(&shape,x,y,&mut pixels){
       assert_eq!(end.to_bits(),f(8).to_bits());
       assert_eq!(c.fpsr,f(12).to_bits());
       for (p,q) in pixels.chunks_exact(4).zip(e[16..].chunks_exact(4)){
          if p!=q{
           if failed<1{println!("{} {} {:?} {:?} expected {:?} at {} {}",i,j,shape,p,q,x,y)}
           failed+=1;
          }
          x+=f32::from_le_bytes(b[268..272].try_into().unwrap());
          count+=1;
       }
      }else{reject+=256;}
    }
    fail+=failed;
 }
 println!("{} matched, {} mismatches, {} rejected", count-fail,fail,reject);
 assert!(fail==0 && count>330000);
}
