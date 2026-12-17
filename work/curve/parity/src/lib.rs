#[path="../../../Vetro/crates/vetro-machine/src/shape.rs"]
mod shape;
use vetro_cpu::Cpu;
#[unsafe(no_mangle)]
pub extern "C" fn verify()->u32{
 let mut raster=shape::Cache::default();
 let mut count=0;
 let expect=include_bytes!("../../expected");
 for (i,b) in include_bytes!("../../fixtures").chunks_exact(284).enumerate(){
    let mut c=Cpu::new();
    for (i,k) in [1,2,4,9,10,11,12,13,14,15,17,21,23,25,26,27,28,29,30,31,3].iter().enumerate(){c.v[*k]=u64::from_le_bytes(b[4+i*8..12+i*8].try_into().unwrap())as u128}
    c.x[8]=0x57f0;c.x[9]=0xffff8000;c.x[10]=0x7fff;
    c.fpsr=0x800001b;
    let shape=shape::Shape::from_guest(&c,b[172..276].try_into().unwrap()).unwrap();
    for j in 0..44{
      let off=(44*i+j)*1040;
      let e=&expect[off..off+1040];
      let f=|i:usize|f32::from_le_bytes(e[i..i+4].try_into().unwrap());
      let origin=u64::from_le_bytes(e[0..8].try_into().unwrap());
      let mut pixels=[0;1024];
      if let Some((end,_))=raster.render(shape,origin,&mut pixels){
       assert_eq!(end as u32,f(8).to_bits());
       assert_eq!(c.fpsr,f(12).to_bits());
       assert_eq!(pixels,e[16..]);
       pixels.fill(0);
       assert_eq!(raster.render(shape,origin,&mut pixels),Some((end,true)));
       assert_eq!(pixels,e[16..]);
       count+=256;
      }
    }
 }
 count
}
#[unsafe(no_mangle)]
pub extern "C" fn grid(ptr:*mut u8){
 let b=&include_bytes!("../../synthetic")[284..568];
 let mut c=Cpu::new();
 for (i,k) in [1,2,4,9,10,11,12,13,14,15,17,21,23,25,26,27,28,29,30,31,3].iter().enumerate(){c.v[*k]=u64::from_le_bytes(b[4+i*8..12+i*8].try_into().unwrap())as u128}
 c.x[8]=0x57f0;c.x[9]=0xffff8000;c.x[10]=0x7fff;
 c.fpsr=0x800001b;
 let shape=shape::Shape::from_guest(&c,b[172..276].try_into().unwrap()).unwrap();
 let raster=shape::Raster::default();
 let pixels=unsafe{std::slice::from_raw_parts_mut(ptr,262144)};
 for i in 0..256{raster.draw(&shape,-31.25,-31.875+0.25*i as f32,&mut pixels[1024*i..1024*i+1024]).unwrap();}
}
#[unsafe(no_mangle)]
pub extern "C" fn allocate()->*mut u8{Box::leak(vec![0;262144].into_boxed_slice()).as_mut_ptr()}
