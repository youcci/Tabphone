use vetro_cpu::{Cpu,Memory,UserMemory,Perm};
use std::sync::atomic::{AtomicU32,Ordering};
#[path="../../../../Vetro/crates/vetro-machine/src/half.rs"] mod half;
#[path="../../../../Vetro/crates/vetro-machine/src/merge.rs"] mod merge;
#[derive(Clone,Copy,PartialEq,Eq)]
enum Access{Read,Write,Fetch}
struct AccessReq{access:Access,el:u8,aligned:bool}
struct TranslationRegs;
struct TestRam{mem:UserMemory,watch:u64,trap:u64}
impl TestRam{fn ram_write(&mut self,pa:u64,b:&[u8])->Option<bool>{ self.mem.write(pa,b).ok()?;Some(false) }
 fn is_watched(&self,p:u64)->bool{self.watch==p}
 fn write_trapped(&self,p:u64)->bool{self.trap==p}
 fn ram_prepare(&self,pa:u64,n:usize)->bool{pa>=0x4000 && pa+n as u64<=0x8000}
}
struct Map{phys:TestRam,deny:u64,alias:bool}
impl Map{
 fn translate(&mut self,_:&TranslationRegs,va:u64,r:AccessReq)->Result<u64,()>{
   assert_eq!(r.el,0);
   if va>>12==self.deny && r.access==Access::Read{return Err(())}
   Ok(if self.alias && va>=0x6000 {va-0x2000}else{va})
 }
 fn read_phys_ram(&mut self,pa:u64,b:&mut [u8])->bool{self.phys.mem.read(pa,b).is_ok()}
}
struct Image{base:u64,pitch:u64,width:usize,height:usize}
#[derive(Default)]
struct Scratch{pair:Vec<u8>,rows:Vec<u8>,writes:Vec<(u64,usize)>,probe:Vec<u8>,verified:[Vec<u8>;21]}
pub const VIMAGE_EXPAND: u64 = 0x247a7e3b8;
pub const VIMAGE_OVER: u64 = 0x247c1a6d8;
pub const QC_MODULATE: u64 = 0x1845b32f4;
pub const QC_MIX: u64 = 0x1845b3424;
pub const QC_LUMA: u64 = 0x1845b2c0c;
pub const QC_MERGE: u64 = 0x1845b2e60;
pub const QC_DISTANCE: u64 = 0x184598ef4;
pub const QC_HALF_ROW: u64 = 0x1845a32c4;
pub const QC_TINT: u64 = 0x1845b3760;
pub const QC_RGB_ROW: u64 = 0x18459b73c;
pub const QC_RGB_AFFINE: u64 = 0x18459b7f0;
pub const QC_MASK_ROW: u64 = 0x1845a0620;
pub const QC_MASK_AFFINE: u64 = 0x1845a06f8;
pub const QC_RGB_EDGE: u64 = 0x18459b8a8;
pub const QC_MASK_EDGE: u64 = 0x1845a07d4;
pub const RB_MATRIX: u64 = 0x1b377f2f0;
pub const VIMAGE_PACK: u64 = 0x247a7e48c;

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
    fn qualified(&mut self, bus: &mut Map, regs: &TranslationRegs, entry: u64) -> bool {
        let (slot, len, hash) = match entry {
            0x1845a3258 => (12, 0x1e0, 0x1ab47b7abf22f95c),
            0x1845ba5c8 => (13, 0xf4, 0x9bf0870f4b223e0a),
            0x1845655cc => (14, 0x50, 0xb27ca467f40ab9eb),
            QC_LUMA => (19, 40, 0x2ccad1152b739f8e),
            LUMA_LEAF => (20, 156, 0x03e795d4d600916c),
            QC_MODULATE => (17, 0x70, 0xdef85112bc7f93d9),
            QC_MIX => (18, 0x60, 0x768592d80032fe8e),
            QC_MERGE => (16, 0x150, 0xc3a506a2084d2c97),
            QC_DISTANCE => (15, 0x2b0, 0x2e072ef9d0d7b53b),
            QC_TINT => (11, 0x12c, 0xa42eb9077e18ad35),
            RB_MATRIX => (0, 0xb0, 0x7e0d30dfec134295),
            VIMAGE_OVER => (1, 0x25c, 0xc90e7f93d1920673u64),
            VIMAGE_EXPAND => (2, 0xd4, 0xd3edcc8c92de8981u64),
            QC_RGB_ROW => (3, 0xb4, 0x7581422494075c37),
            QC_RGB_AFFINE => (4, 0xb8, 0x04c0b10152c89f1c),
            QC_MASK_ROW => (5, 0xd8, 0x6e92c7dacd2efe5d),
            QC_MASK_AFFINE => (6, 0xdc, 0x61d2049bfa546db2),
            QC_RGB_EDGE => (7, 0x108, 0x4bcfe9d4ba8528cc),
            QC_MASK_EDGE => (8, 0x12c, 0x18e1ba15468e79ea),
            VIMAGE_PACK => (9, 0x9c, 0x82bc016d79b25a22),
            // The exponent-to-bias table used by VIMAGE_PACK.
            0x247d1c4f0 => (10, 2048, 0xeb7f3bf6d4054b25),
            _ => return false,
        };
        if self.probe.len() < len {
            self.probe.resize(len, 0);
        }
        let current = &mut self.probe[..len];
        if read(bus, regs, entry, current).is_none() {
            return false;
        }
        let known = &mut self.verified[slot];
        if known.is_empty() {
            if fingerprint(current) != hash {
                return false;
            }
            known.extend_from_slice(current);
            return true;
        }
        current == known.as_slice()
    }
}
fn fingerprint(code: &[u8]) -> u64 {
    code.chunks_exact(4)
        .fold(0xcbf29ce484222325u64, |h, w| (h ^ word(w, 0) as u64).wrapping_mul(0x100000001b3))
}


impl Scratch{
 fn commit(&self,b:&mut Map){
   let mut o=0;
   for &(pa,len) in &self.writes{b.phys.mem.write(pa,&self.pair[o..o+len]).unwrap();o+=len;}
 }
    fn luma_row(
        &mut self,
        cpu: &mut Cpu,
        bus: &mut Map,
        regs: &TranslationRegs,
    ) -> Option<()> {
        let [count, src, bg, dst] = cpu.x[19..23].try_into().ok()?;
        if !(8..=256).contains(&count)
            || cpu.x[..4] != [dst, bg, src, count]
            || (dst | bg | src) & 3 != 0
            || [dst, bg, src, cpu.sp].into_iter().any(|a| a >= (1 << 48) - 1024)
        {
            return None;
        }
        let translate = |bus: &mut Map, va, access| {
            bus.translate(regs, va, AccessReq { access, el: 0, aligned: true }).ok()
        };
        let mut code = [0; 2];
        for (page, pc) in code.iter_mut().zip([QC_LUMA, LUMA_LEAF]) {
            // Both signatures are contained in a single 4 KiB page.
            let pa = translate(bus, pc, Access::Fetch)?;
            if translate(bus, pc, Access::Read)? != pa || !self.qualified(bus, regs, pc) {
                return None;
            }
            *page = pa >> 12;
        }
        let scratch = translate(bus, cpu.sp + 4, Access::Write)?;
        if translate(bus, cpu.sp + 4, Access::Read)? != scratch
            || code.contains(&(scratch >> 12))
            || bus.phys.is_watched(scratch >> 12)
            || bus.phys.write_trapped(scratch >> 12)
            || !bus.phys.ram_prepare(scratch, 4)
        {
            return None;
        }
        // Keep one pixel on ARM. Check the entire input span, including
        // that final pixel, against both the writes and the scratch word.
        let n = count as usize - 1;
        let bytes = 4 * n;
        let img = Image { base: dst, pitch: bytes as u64, width: n, height: 1 };
        destination(bus, regs, &img, &mut self.writes, 4)?;
        let overlaps_scratch = |pa: u64, len: usize| pa < scratch + 4 && scratch < pa + len as u64;
        if self.writes.iter().any(|&(pa, len)| overlaps_scratch(pa, len) || code.contains(&(pa >> 12))) {
            return None;
        }
        let mut load = |mut va: u64, mut out: &mut [u8]| -> Option<()> {
            let in_place = va == dst;
            let mut part = 0;
            while !out.is_empty() {
                let len = out.len().min(4096 - (va as usize & 4095));
                let pa = translate(bus, va, Access::Read)?;
                if overlaps_scratch(pa, len)
                    || in_place && self.writes.get(part).is_some_and(|w| w.0 != pa)
                    || self.writes.iter().enumerate().any(|(i, &(p, l))| {
                        (!in_place || i != part) && pa < p + l as u64 && p < pa + len as u64
                    })
                    || !bus.read_phys_ram(pa, &mut out[..len])
                {
                    return None;
                }
                va += len as u64;
                out = &mut out[len..];
                part += 1;
            }
            Some(())
        };
        self.pair.resize(bytes + 4, 0);
        self.rows.resize(bytes + 4, 0);
        load(bg, &mut self.pair)?;
        load(src, &mut self.rows)?;
        let (table, gpu) = luma_table();
        let last = bytes - 4;
        let blue = self.pair[last];
        let mut result = (0, 0, 0);
        for i in (0..bytes).step_by(4) {
            result = crate::composite::luma_pixel(word(&self.pair, i), word(&self.rows, i), table);
            self.pair[i..i + 4].copy_from_slice(&result.0.to_le_bytes());
        }
        // Recreate the final translated call's stack slot, volatile
        // registers and flags at the taken B.NE, before the last pixel.
        bus.phys.ram_write(scratch, &result.0.to_le_bytes()).expect("preflighted stack word");
        self.commit(bus);
        cpu.x[0] = cpu.sp + 4;
        cpu.x[1] = u64::from(word(&self.rows, last));
        cpu.x[8..15].copy_from_slice(&[
            u64::from(result.0),
            u64::from(result.1),
            result.2,
            u64::from(blue) * 19,
            54,
            183,
            19,
        ]);
        cpu.x[19] = 1;
        for ptr in &mut cpu.x[20..23] {
            *ptr += bytes as u64;
        }
        cpu.x[30] = QC_LUMA + 24;
        cpu.nzcv = 1 << 29; // SUBS X19, X19, #1 with X19 = 2
        if *gpu { &LUMA_GPU } else { &LUMA_LOCAL }.fetch_add(n as u32, Ordering::Relaxed);
        LOCAL.fetch_add(1, Ordering::Relaxed);
        Some(())
    }
}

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
