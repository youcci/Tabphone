use vetro_cpu::{Cpu,Memory,UserMemory,Perm};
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
fn word(buf: &[u8], i: usize) -> u32 {
    u32::from_le_bytes(buf[i..i + 4].try_into().unwrap())
}
fn destination(
    bus: &mut Map,
    regs: &TranslationRegs,
    img: &Image,
    writes: &mut Vec<(u64, usize)>,
    bpp: usize,
) -> Option<()> {
    writes.clear();
    let packed = img.pitch == (img.width * bpp) as u64;
    let (rows, span) = if packed { (1, img.width * img.height * bpp) } else { (img.height, img.width * bpp) };
    for y in 0..rows {
        let mut addr = img.base + y as u64 * img.pitch;
        let mut left = span;
        while left > 0 {
            let len = left.min(4096 - (addr as usize & 4095));
            let pa =
                bus.translate(regs, addr, AccessReq { access: Access::Write, el: 0, aligned: false }).ok()?;
            if bus.phys.is_watched(pa >> 12)
                || bus.phys.write_trapped(pa >> 12)
                || !bus.phys.ram_prepare(pa, len)
            {
                return None;
            }
            writes.push((pa, len));
            addr += len as u64;
            left -= len;
        }
    }
    Some(())
}
impl Scratch{
 fn qualified(&self,_:&mut Map,_:&TranslationRegs,_:u64)->bool{true}
 fn commit(&self,b:&mut Map){
   let mut o=0;
   for &(pa,len) in &self.writes{b.phys.mem.write(pa,&self.pair[o..o+len]).unwrap();o+=len;}
 }
    fn composite_row(
        &mut self,
        cpu: &mut Cpu,
        bus: &mut Map,
        regs: &TranslationRegs,
        entry: u64,
    ) -> Option<()> {
        let masked = entry == QC_MIX;
        let size = if masked { 4 } else { 3 };
        let count = cpu.x[size];
        let ptrs = if masked { 4 } else { 2 };
        if !(8..=256).contains(&count)
            || !matches!((masked, cpu.x[30]), (false, 0x1845b627c) | (true, 0x1845b3934 | 0x1845b3638))
            || cpu.x[..ptrs].iter().any(|a| a & 3 != 0 || *a >= (1 << 48) - 1024)
            || !self.qualified(bus, regs, entry)
        {
            return None;
        }
        let n = count as usize - 1;
        let bytes = 4 * n;
        let img = Image { base: cpu.x[0], pitch: bytes as u64, width: n, height: 1 };
        destination(bus, regs, &img, &mut self.writes, 4)?;
        let mut load = |mut va: u64, mut out: &mut [u8]| -> Option<()> {
            while !out.is_empty() {
                let len = out.len().min(4096 - (va as usize & 4095));
                let pa = bus
                    .translate(regs, va, AccessReq { access: Access::Read, el: 0, aligned: false })
                    .ok()?;
                if self.writes.iter().any(|&(p, l)| pa < p + l as u64 && p < pa + len as u64)
                    || !bus.read_phys_ram(pa, &mut out[..len])
                {
                    return None;
                }
                va += len as u64;
                out = &mut out[len..];
            }
            Some(())
        };
        self.pair.resize(bytes, 0);
        load(cpu.x[1], &mut self.pair)?;
        if masked {
            self.rows.resize(2 * bytes, 0);
            let (other, mask) = self.rows.split_at_mut(bytes);
            load(cpu.x[2], other)?;
            load(cpu.x[3], mask)?;
            crate::composite::mix(&mut self.pair, other, mask);
        } else {
            crate::composite::modulate(&mut self.pair, cpu.x[2] as u32);
        }
        self.commit(bus);
        for p in &mut cpu.x[..ptrs] {
            *p += bytes as u64;
        }
        cpu.x[size] = 1;
        if masked { &MIXED } else { &MODULATED }.fetch_add(n as u32, Ordering::Relaxed);
        LOCAL.fetch_add(1, Ordering::Relaxed);
        Some(())
    }
}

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
    if slot==4{c.x[2]=0x57f4;c.x[3]=0x7800;}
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
