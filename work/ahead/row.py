from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src/blend.rs').read_text()
s=Path('smooth/oracle/src/bin/row.rs').read_text()
s=s[:s.index('    fn merge_row(')]+src[src.index('    fn composite_row('):src.index('    // The guest merges')].replace('MmuBus<impl SysPhys>', 'Map')+'}\n'
s+="""
#[path="../../../../Vetro/crates/vetro-machine/src/composite.rs"] mod composite;
const QC_MODULATE:u64=0x1845b32f4;
const QC_MIX:u64=0x1845b3424;
static MIXED:AtomicU32=AtomicU32::new(0);
static MODULATED:AtomicU32=AtomicU32::new(0);
fn main(){
 let mut seed=0x87654321u32;
 let mut rand=||{seed=seed.wrapping_mul(1664525).wrapping_add(1013904223);seed};
 for (mode,entry,lr,lead,len)in [("modulate",QC_MODULATE,0x1845b627c,9,17u64),("mix",QC_MIX,0x1845b3934,1,21),("mix",QC_MIX,0x1845b3638,1,21)]{
 let mut m=UserMemory::new();
 m.map(0x1000,std::fs::read(format!("ahead/{mode}")).unwrap(),Perm::RX).unwrap();
 m.map_zeroed(0x4000,0x4000,Perm::RW);
 let mut b=Map{phys:TestRam{mem:m,watch:0,trap:0},deny:0,alias:false};
 let mut scratch=Scratch::default();
 let mut pixels=0;
 let mut c=Cpu::new();
 let slot=if mode=="mix"{4}else{3};
 for count in 8..=256u64{
  for case in 0..4{
    let mut image=vec![0u8;16384];
    for p in image.chunks_mut(4){p.copy_from_slice(&rand().to_le_bytes());}
    for reg in &mut c.x{*reg=rand() as u64 | (rand()as u64)<<32;}
    c.x[0]=[0x4ff8,0x5000-4*(count-1),0x4f00,0x4800][case];c.x[1]=c.x[0]+0x2000;
    if slot==4{c.x[2]=0x57f4;c.x[3]=0x71fc;}
    c.x[slot]=count;c.x[30]=lr;c.sp=0x4200;
    c.fpsr=0x800001b;c.pc=0x1000;
    b.phys.mem.write(0x4000,&image).unwrap();
    let mut want=c.clone();
    for _ in 0..lead+len*count{want.step(&mut b.phys.mem).unwrap();}
    let mut expected=vec![0;16384];
    b.phys.mem.read(0x4000,&mut expected).unwrap();
    b.phys.mem.write(0x4000,&image).unwrap();
    let mut got=c.clone();
    scratch.composite_row(&mut got,&mut b,&TranslationRegs,entry).unwrap();
    assert_eq!(got.x[slot],1);
    for _ in 0..lead+len{got.step(&mut b.phys.mem).unwrap();}
    assert_eq!(got,want);
    b.phys.mem.read(0x4000,&mut image).unwrap();
    assert_eq!(image,expected);
    pixels+=count;
  }
 }
 let mut bytes=vec![0;16384];b.phys.mem.read(0x4000,&mut bytes).unwrap();
 for i in 0..10{
   let mut got=c.clone();
   b.alias=i==0;b.phys.trap=if i==1{4}else{0};b.deny=if i==2{6}else{0};b.phys.watch=if i==3{4}else{0};
   match i{
    4=>got.x[0]+=2,5=>got.x[1]=0x4804,6=>got.x[slot]=7,7=>got.x[slot]=257,
    8=>got.x[30]+=4,9=>got.x[1]=u64::MAX-3,_=>{}
   }
   let before=got.clone();
   assert_eq!(scratch.composite_row(&mut got,&mut b,&TranslationRegs,entry),None,"case {i}");
   assert_eq!(got,before);
   let mut check=vec![0;16384];b.phys.mem.read(0x4000,&mut check).unwrap();assert_eq!(check,bytes);
 }
 println!("{mode}: 996 full rows ({pixels} pixels) exact CPU, stack and memory. 10 rejection cases clean.");
 }
}
"""
s=s.replace('0x71fc','0x7800')
Path('smooth/oracle/src/bin/colors.rs').write_text(s)
