from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src/blend.rs').read_text()
main=Path('smooth/oracle/src/main.rs').read_text()
out='''use vetro_cpu::{Cpu,Memory,UserMemory,Perm};
use std::sync::atomic::{AtomicU32,Ordering};
#[path="../../../../Vetro/crates/vetro-machine/src/half.rs"] mod half;
#[path="../../../../Vetro/crates/vetro-machine/src/merge.rs"] mod merge;
#[derive(Clone,Copy,PartialEq,Eq)]
enum Access{Read,Write}
struct AccessReq{access:Access,el:u8,aligned:bool}
struct TranslationRegs;
struct TestRam{mem:UserMemory,watch:u64,trap:u64}
impl TestRam{
 fn is_watched(&self,p:u64)->bool{self.watch==p}
 fn write_trapped(&self,p:u64)->bool{self.trap==p}
 fn ram_prepare(&self,pa:u64,n:usize)->bool{pa>=0x4000 && pa+n as u64<=0x8000}
}
struct Map{phys:TestRam,deny:u64,alias:bool}
impl Map{
 fn translate(&mut self,_:&TranslationRegs,va:u64,r:AccessReq)->Result<u64,()>{
   assert_eq!(r.el,0);assert!(!r.aligned);
   if va>>12==self.deny && r.access==Access::Read{return Err(())}
   Ok(if self.alias && va>=0x6000 {va-0x2000}else{va})
 }
 fn read_phys_ram(&mut self,pa:u64,b:&mut [u8])->bool{self.phys.mem.read(pa,b).is_ok()}
}
struct Image{base:u64,pitch:u64,width:usize,height:usize}
#[derive(Default)]
struct Scratch{pair:Vec<u8>,rows:Vec<u8>,writes:Vec<(u64,usize)>}
const QC_MERGE:u64=0x1845b2e60;
static MERGE_GPU:AtomicU32=AtomicU32::new(0);
static MERGE_LOCAL:AtomicU32=AtomicU32::new(0);
static LOCAL:AtomicU32=AtomicU32::new(0);
fn read(b:&mut Map,_:&TranslationRegs,va:u64,dst:&mut [u8])->Option<()> {b.phys.mem.read(va,dst).ok()}
fn merge_table()->&'static (Vec<merge::Entry>,bool){
 static TABLE:std::sync::OnceLock<(Vec<merge::Entry>,bool)>=std::sync::OnceLock::new();
 TABLE.get_or_init(||((0..65536).map(merge::entry).collect(),false))
}
'''
out+=src[src.index('fn word('):src.index('fn wide(')]
out+=src[src.index('fn destination('):src.index('fn simd(')]
out+='''impl Scratch{
 fn qualified(&self,_:&mut Map,_:&TranslationRegs,_:u64)->bool{true}
 fn commit(&self,b:&mut Map){
   let mut o=0;
   for &(pa,len) in &self.writes{b.phys.mem.write(pa,&self.pair[o..o+len]).unwrap();o+=len;}
 }
'''
out+=src[src.index('    fn merge_row('):src.index('    fn half_row(')]+'}\n'
out=out.replace('MmuBus<impl SysPhys>', 'Map')
out+=main[main.index('fn main(){'):main.index(' let mut out=')]
out+=main[main.index(' let mut c='):main.index(' let mut of=')]
out+='''
 let mut b=Map{phys:TestRam{mem:m,watch:0,trap:0},deny:0,alias:false};
 let mut scratch=Scratch::default();
 let mut pixels=0;
 for count in 8..=256u64{
  for case in 0..3{
    let mut image=vec![0u8;16384];
    for p in image.chunks_mut(4){p.copy_from_slice(&rand().to_le_bytes());}
    image[256..260].copy_from_slice(&12f32.to_le_bytes());
    c.x[0]=[0x4ff8,0x5000-4*(count-1),0x4f00][case];c.x[1]=c.x[0];
    c.x[2]=c.x[0]+0x2000;c.x[3]=count;c.x[30]=0x1845b48dc;
    c.fpsr=0x800001b;c.pc=0x1000;
    for i in [8,19,20,21,22,23,24,25]{c.v[i]=rand() as u128|((rand()as u128)<<96);}
    b.phys.mem.write(0x4000,&image).unwrap();
    let mut want=c.clone();
    for _ in 0..83*count{want.step(&mut b.phys.mem).unwrap();}
    let mut expected=vec![0;16384];
    b.phys.mem.read(0x4000,&mut expected).unwrap();
    b.phys.mem.write(0x4000,&image).unwrap();
    let mut got=c.clone();
    scratch.merge_row(&mut got,&mut b,&TranslationRegs).unwrap();
    assert_eq!(got.x[3],1);
    for _ in 0..83{got.step(&mut b.phys.mem).unwrap();}
    assert_eq!(got,want);
    b.phys.mem.read(0x4000,&mut image).unwrap();
    assert_eq!(image,expected);
    pixels+=count;
  }
 }
 let mut bytes=vec![0;16384];b.phys.mem.read(0x4000,&mut bytes).unwrap();
 for i in 0..12{
   let mut got=c.clone();
   b.alias=i==0;b.phys.trap=if i==1{5}else{0};b.deny=if i==2{7}else{0};b.phys.watch=if i==3{4}else{0};
   match i{
    4=>got.x[0]+=4,5=>got.x[2]=0x400c,6=>got.x[4]=got.x[0],7=>got.x[3]=257,
    8=>got.x[30]+=4,9=>got.fpcr=1,10=>got.fpsr=0,11=>got.v[1]^=1,_=>{}
   }
   let before=got.clone();
   assert_eq!(scratch.merge_row(&mut got,&mut b,&TranslationRegs),None,"case {i}");
   assert_eq!(got,before);
   let mut check=vec![0;16384];b.phys.mem.read(0x4000,&mut check).unwrap();assert_eq!(check,bytes);
 }
 println!("747 full rows ({pixels} pixels) exact CPU, stack and memory. 12 rejection cases clean.");
}
'''
Path('smooth/oracle/src/bin/row.rs').write_text(out)
