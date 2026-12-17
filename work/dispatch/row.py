from pathlib import Path
from kernel import read
for pc,n,filename in [(0x1845b2c0c,40,'row'),(0x1845bb5f8,156,'leaf')]:
 d=bytearray(4096);d[pc%4096:pc%4096+n]=read(pc,n)
 Path('dispatch/'+filename+'.private').write_bytes(d)
src=Path('Vetro/crates/vetro-machine/src/blend.rs').read_text()
s=Path('smooth/oracle/src/bin/row.rs').read_text()
s=s[:s.index('    fn merge_row(')]+src[src.index('    fn luma_row('):src.index('    // The guest merges')].replace('MmuBus<impl SysPhys>', 'Map').replace('MmuBus<_>', 'Map')+'}\n'
s=s.replace('enum Access{Read,Write}', 'enum Access{Read,Write,Fetch}').replace('assert!(!r.aligned);','').replace('impl TestRam{','impl TestRam{fn ram_write(&mut self,pa:u64,b:&[u8])->Option<bool>{ self.mem.write(pa,b).ok()?;Some(false) }')
s=s.replace(' fn qualified(&self,_:&mut Map,_:&TranslationRegs,_:u64)->bool{true}',src[src.index('    fn qualified('):src.index('// Cache the physical spans')].replace('&mut impl SysBus','&mut Map').replace('    }\n}\nfn fingerprint','    }\n}\nfn fingerprint')+'\nimpl Scratch{')
s=s.replace('writes:Vec<(u64,usize)>','writes:Vec<(u64,usize)>,probe:Vec<u8>,verified:[Vec<u8>;21]')
s=s.replace('const QC_MERGE:u64=0x1845b2e60;',Path('Vetro/crates/vetro-jit/src/sys.rs').read_text().split('// Interpreter boundaries')[1].split('pub const CA_TRANSFORM')[0].split('\n',1)[1])
s+="""
#[path="../../../../Vetro/crates/vetro-machine/src/composite.rs"] mod composite;
const LUMA_LEAF:u64=0x1845bb5f8;
static LUMA_GPU:AtomicU32=AtomicU32::new(0);
static LUMA_LOCAL:AtomicU32=AtomicU32::new(0);
fn luma_table()->&'static (Vec<u32>,bool){
 static TABLE:std::sync::OnceLock<(Vec<u32>,bool)>=std::sync::OnceLock::new();
 TABLE.get_or_init(||((0..65536).map(composite::luma_weights).collect(),false))
}
fn main(){
 let mut seed=0x87654321u32;
 let mut rand=||{seed=seed.wrapping_mul(1664525).wrapping_add(1013904223);seed};
 let mut m=UserMemory::new();
 for (addr,kind) in [(QC_LUMA,"row"),(LUMA_LEAF,"leaf")]{
 m.map(addr&!4095,std::fs::read(format!("dispatch/{kind}.private")).unwrap(),Perm::RX).unwrap();}
 m.map_zeroed(0x4000,0x4000,Perm::RW);
 let mut b=Map{phys:TestRam{mem:m,watch:0,trap:0},deny:0,alias:false};
 let mut scratch=Scratch::default();
 let mut pixels=0;
 let mut c=Cpu::new();
 for count in 8..=256u64{
  for case in 0..6{
    let mut image=vec![0u8;16384];
    for p in image.chunks_mut(4){p.copy_from_slice(&rand().to_le_bytes());}
    for reg in &mut c.x{*reg=rand() as u64 | (rand()as u64)<<32;}
    let dst=[0x4ff8,0x5000-4*(count-1),0x4f00,0x4ff8,0x5000-4*(count-1),0x4800][case];
    let bg=if case==0||case==1||case==4{dst}else{0x5ff8};
    let src=if case==3||case==4{dst}else{0x6ff8};
    c.x[..4].copy_from_slice(&[dst,bg,src,count]);
    c.x[19..23].copy_from_slice(&[count,src,bg,dst]);
    c.x[30]=0x1000;c.sp=0x4200;
    c.fpsr=0x800001b;c.pc=QC_LUMA+4;c.nzcv=0xa0000000;
    b.phys.mem.write(0x4000,&image).unwrap();
    let mut want=c.clone();
    for _ in 0..48*(count-1){want.step(&mut b.phys.mem).unwrap();}
    let mut expected=vec![0;16384];
    b.phys.mem.read(0x4000,&mut expected).unwrap();
    b.phys.mem.write(0x4000,&image).unwrap();
    let mut got=c.clone();
    scratch.luma_row(&mut got,&mut b,&TranslationRegs).unwrap();
    assert_eq!(got.x[19],1);
    assert_eq!(got,want,"count {count}, case {case}");
    b.phys.mem.read(0x4000,&mut image).unwrap();
    assert_eq!(image,expected);
    pixels+=count-1;
  }
 }
 let mut bytes=vec![0;16384];b.phys.mem.read(0x4000,&mut bytes).unwrap();
 for i in 0..15{
   let mut got=c.clone();
   b.alias=i==0;b.phys.trap=if i==1{4}else{0};b.deny=match i{2=>6,10=>LUMA_LEAF>>12,11=>QC_LUMA>>12,_=>0};b.phys.watch=if i==3{4}else{0};
   match i{
    0=>got.x[1]=0x6800,4=>got.x[0]+=2,5=>got.x[1]=0x4804,6=>got.x[3]=7,7=>got.x[3]=257,
    8=>got.sp=0x4800,9=>got.x[1]=u64::MAX-3,12=>got.sp=0x6000,13=>got.x[2]=0x4700,14=>got.x[2]=0x4800-4*255,_=>{}
   }
   for (k,v) in [(19,3),(20,2),(21,1),(22,0)] {got.x[k]=got.x[v];}
   let before=got.clone();
   assert_eq!(scratch.luma_row(&mut got,&mut b,&TranslationRegs),None,"case {i}");
   assert_eq!(got,before);
   let mut check=vec![0;16384];b.phys.mem.read(0x4000,&mut check).unwrap();assert_eq!(check,bytes);
 }
 println!("1494 rows ({pixels} translated pixels) exact CPU, stack and memory. 15 rejection cases clean.");
}
"""
Path('smooth/oracle/src/bin/luma.rs').write_text(s)
