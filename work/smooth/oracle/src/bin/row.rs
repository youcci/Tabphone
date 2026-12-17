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
    fn merge_row(
        &mut self,
        cpu: &mut Cpu,
        bus: &mut Map,
        regs: &TranslationRegs,
    ) -> Option<()> {
        let [dst, first, src, count, param] = cpu.x[..5].try_into().ok()?;
        if !(8..=256).contains(&count)
            || dst != first
            || (dst | src | param) & 3 != 0
            || [dst, src, param, cpu.sp].into_iter().any(|a| a >= (1 << 48) - 1024)
            || cpu.x[30] != 0x1845b48dc
            || cpu.x[8..10] != [0xffff8000, 0x7fff]
            || cpu.fpcr != 0
            || cpu.fpsr & 0x1b != 0x1b
            || cpu.v[..8]
                != [0x2008, 0x2008200820082008, 0x3800, 0xb800, 0x3c00, 0, 0x57f0, 0x57f057f057f057f0]
            || cpu.v[16..19] != [0, 0xd800d800, 0x57f057f0]
            || !self.qualified(bus, regs, QC_MERGE)
        {
            return None;
        }
        let n = count as usize - 1;
        let img = Image { base: dst, pitch: 4 * n as u64, width: n, height: 1 };
        destination(bus, regs, &img, &mut self.writes, 4)?;
        let scratch = bus
            .translate(regs, cpu.sp + 14, AccessReq { access: Access::Write, el: 0, aligned: false })
            .ok()?;
        if bus.phys.is_watched(scratch >> 12)
            || bus.phys.write_trapped(scratch >> 12)
            || !bus.phys.ram_prepare(scratch, 2)
        {
            return None;
        }
        // Check physical ranges, including aliases through distinct guest
        // addresses. No write can change the other input or the width.
        let mut load = |mut addr: u64, mut out: &mut [u8], in_place: bool| -> Option<()> {
            let mut part = 0;
            while !out.is_empty() {
                let len = out.len().min(4096 - (addr as usize & 4095));
                let pa = bus
                    .translate(regs, addr, AccessReq { access: Access::Read, el: 0, aligned: false })
                    .ok()?;
                let end = pa + len as u64;
                if pa < scratch + 2 && scratch < end
                    || in_place && self.writes.get(part).is_some_and(|w| w.0 != pa)
                    || self
                        .writes
                        .iter()
                        .enumerate()
                        .any(|(i, &(p, l))| (!in_place || i != part) && pa < p + l as u64 && p < end)
                    || !bus.read_phys_ram(pa, &mut out[..len])
                {
                    return None;
                }
                addr += len as u64;
                out = &mut out[len..];
                part += 1;
            }
            Some(())
        };
        let mut width = [0; 4];
        load(param, &mut width, false)?;
        if width != 12f32.to_le_bytes() {
            return None;
        }
        self.pair.resize(count as usize * 4, 0);
        self.rows.resize(count as usize * 4, 0);
        load(dst, &mut self.pair, true)?;
        load(src, &mut self.rows, false)?;
        let mut tmp = [0; 2];
        read(bus, regs, cpu.sp + 14, &mut tmp)?;

        let (table, gpu) = merge_table();
        let mut flags = cpu.fpsr;
        for i in (0..n * 4).step_by(4) {
            let pixel = crate::merge::pixel(table, word(&self.pair, i), word(&self.rows, i), &mut flags);
            self.pair[i..i + 4].copy_from_slice(&pixel.to_le_bytes());
        }
        self.commit(bus);
        cpu.fpsr = flags;
        for ptr in &mut cpu.x[..3] {
            *ptr += n as u64 * 4;
        }
        cpu.x[3] = 1;
        if *gpu { &MERGE_GPU } else { &MERGE_LOCAL }.fetch_add(n as u32, Ordering::Relaxed);
        LOCAL.fetch_add(1, Ordering::Relaxed);
        Some(())
    }

}
fn main(){
 let mut m=UserMemory::new();
 m.map(0x1000,std::fs::read("smooth/inner").unwrap(),Perm::RX).unwrap();
 m.map_zeroed(0x4000,0x4000,Perm::RW);
 let mut c=Cpu::new();
 for (i,k) in [0,1,2,3,4,5,6,7,16,17,18].iter().enumerate(){c.v[*k]=[0x2008,0x2008200820082008,0x3800,0xb800,0x3c00,0,0x57f0,0x57f057f057f057f0,0,0xd800d800,0x57f057f0][i]}
 c.x[8]=0xffff8000;c.x[9]=0x7fff;
 c.sp=0x4000;c.x[4]=0x4100;
 m.write(0x4100,&12f32.to_le_bytes()).unwrap();
 let mut seed=0x12345678u32;
 let mut rand=||{seed=seed.wrapping_mul(1664525).wrapping_add(1013904223);seed};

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
