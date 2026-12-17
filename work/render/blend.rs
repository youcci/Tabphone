//! Browser translation of two arm64e vImage leaves: premultiplied BGRA8
//! source-over and planar binary16 to binary32. Check the code and ABI.
//! No changes are made to guest code, signed images or page tables.
use crate::panel::read;
use std::arch::wasm32::*;
use std::cell::RefCell;
use std::sync::atomic::{AtomicU32, Ordering};
use vetro_cpu::sys::{AccessReq, SysBus, TranslationRegs};
use vetro_cpu::{Access, Cpu};
use vetro_jit::{
    SysPhys,
    sys::{VIMAGE_EXPAND, VIMAGE_OVER, translation_regs},
};
use vetro_mmu::MmuBus;

#[link(wasm_import_module = "vetro_host")]
unsafe extern "C" {
    // The result replaces the first 4*pixels bytes. The buffer remains
    // unchanged if the GPU times out or the device is lost.
    fn blend_over(ptr: *mut u8, pixels: usize, expand: u32) -> u32;
}

const LIMIT: usize = 1024 * 1024;
static GPU: AtomicU32 = AtomicU32::new(0);
static LOCAL: AtomicU32 = AtomicU32::new(0);
pub fn counts() -> u64 {
    (u64::from(GPU.load(Ordering::Relaxed)) << 32) | u64::from(LOCAL.load(Ordering::Relaxed))
}
struct Image {
    base: u64,
    pitch: u64,
    width: usize,
    height: usize,
}
impl Image {
    fn descriptor(bus: &mut impl SysBus, regs: &TranslationRegs, ptr: u64, bpp: u64) -> Option<Self> {
        let mut bytes = [0; 32];
        read(bus, regs, ptr, &mut bytes)?;
        let field = |i: usize| u64::from_le_bytes(bytes[i..i + 8].try_into().unwrap());
        let (base, height, width, pitch) = (field(0), field(8), field(16), field(24));
        if base == 0
            || width == 0
            || height == 0
            || width > 16384
            || height > 4096
            || pitch < width * bpp
            || pitch > 1 << 24
            || base.checked_add(pitch * height)? > 1 << 48
        {
            return None;
        }
        Some(Self { base, pitch, width: width as usize, height: height as usize })
    }
    fn overlaps(&self, dst: &Self) -> bool {
        if self.base == dst.base && self.pitch == dst.pitch {
            return false;
        }
        let end = |img: &Self| img.base + img.pitch * (dst.height as u64 - 1) + dst.width as u64 * 4;
        self.base < end(dst) && dst.base < end(self)
    }
}
#[derive(Default)]
struct Scratch {
    pair: Vec<u8>,
    writes: Vec<(u64, usize)>,
    // Calibrate on a real tile per core and revisit after a workload change.
    min_gpu: [usize; 2],
    since_probe: [u32; 2],
}
thread_local! {static SCRATCH:RefCell<Scratch>=RefCell::new(Scratch::default());}

fn qualified(bus: &mut impl SysBus, regs: &TranslationRegs, entry: u64) -> bool {
    let (len, hash) =
        if entry == VIMAGE_OVER { (0x25c, 0xc90e7f93d1920673u64) } else { (0xd4, 0xd3edcc8c92de8981u64) };
    let mut code = [0; 0x25c];
    read(bus, regs, entry, &mut code[..len]).is_some()
        && code[..len].chunks_exact(4).fold(0xcbf29ce484222325u64, |h, w| {
            (h ^ u32::from_le_bytes(w.try_into().unwrap()) as u64).wrapping_mul(0x100000001b3)
        }) == hash
}

// Cache the physical spans of the destination only for the lifetime of the
// operation. Check every mapping before dispatch and commit only to RAM.
// The guest's TLB invalidation cannot finish until this core acknowledges it.
fn destination(
    bus: &mut MmuBus<impl SysPhys>,
    regs: &TranslationRegs,
    img: &Image,
    writes: &mut Vec<(u64, usize)>,
) -> Option<()> {
    writes.clear();
    let mut scratch = [0; 4096];
    let packed = img.pitch == img.width as u64 * 4;
    let (rows, span) = if packed { (1, img.width * img.height * 4) } else { (img.height, img.width * 4) };
    for y in 0..rows {
        let mut addr = img.base + y as u64 * img.pitch;
        let mut left = span;
        while left > 0 {
            let len = left.min(4096 - (addr as usize & 4095));
            let pa =
                bus.translate(regs, addr, AccessReq { access: Access::Write, el: 0, aligned: false }).ok()?;
            if bus.phys.is_watched(pa >> 12)
                || bus.phys.write_trapped(pa >> 12)
                || !bus.phys.ram_read(pa, &mut scratch[..len])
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
fn simd(fg: &mut [u8], bg: &[u8], width: usize) -> bool {
    let mut saturated = false;
    for (f, b) in fg.chunks_exact_mut(4 * width).zip(bg.chunks_exact(4 * width)) {
        let vec_len = f.len() / 32 * 32;
        // The guest uses saturating vector adds for groups of eight pixels
        // and a scalar tail. Only the former sets FPSR.QC.
        for i in (0..vec_len).step_by(16) {
            // SAFETY: i..i+16 is within both rows. WebAssembly permits
            // unaligned vector loads and stores.
            unsafe {
                let x = v128_load(f.as_ptr().add(i).cast());
                let y = v128_load(b.as_ptr().add(i).cast());
                let a = i8x16_shuffle::<3, 3, 3, 3, 7, 7, 7, 7, 11, 11, 11, 11, 15, 15, 15, 15>(x, x);
                let round = |n| {
                    let p = i16x8_add(n, i16x8_splat(128));
                    u16x8_shr(i16x8_add(p, u16x8_shr(p, 8)), 8)
                };
                let k = u8x16_narrow_i16x8(
                    round(u16x8_extmul_low_u8x16(y, a)),
                    round(u16x8_extmul_high_u8x16(y, a)),
                );
                let v = i8x16_sub(y, k);
                saturated |= v128_any_true(u8x16_lt(i8x16_add(x, v), x));
                v128_store(f.as_mut_ptr().add(i).cast(), u8x16_add_sat(x, v));
            }
        }
        for i in (vec_len..f.len()).step_by(4) {
            let a = u32::from(f[i + 3]);
            for c in i..i + 4 {
                let v = b[c] - (((u32::from(b[c]) * a + 128) * 257) >> 16) as u8;
                f[c] = f[c].saturating_add(v);
            }
        }
    }
    saturated
}
// Exact conversion, including signed zero and subnormals. Non-finite
// inputs retain the guest implementation and its FP exception behavior.
fn expand_half(pair: &mut [u8], n: usize) {
    for i in (0..n).rev() {
        let h = u16::from_le_bytes([pair[2 * i], pair[2 * i + 1]]) as u32;
        let sign = (h & 0x8000) << 16;
        let bits = if h & 0x7c00 == 0 {
            (((h & 1023) as f32) * (1.0 / 16777216.0)).to_bits()
        } else {
            ((h & 0x7fff) << 13) + 0x38000000
        };
        pair[i * 4..i * 4 + 4].copy_from_slice(&(sign | bits).to_le_bytes());
    }
}

impl Scratch {
    fn run(
        &mut self,
        cpu: &Cpu,
        bus: &mut MmuBus<impl SysPhys>,
        regs: &TranslationRegs,
        entry: u64,
    ) -> Option<bool> {
        let expand = entry == VIMAGE_EXPAND;
        let op = expand as usize;
        let d = Image::descriptor(bus, regs, cpu.x[if expand { 1 } else { 2 }], 4)?;
        let n = d.width * d.height;
        if n > LIMIT
            || d.height as u64 != cpu.x[8]
            || (expand && d.width as u64 != cpu.x[9])
            || !qualified(bus, regs, entry)
        {
            return None;
        }
        destination(bus, regs, &d, &mut self.writes)?;
        let bpp = if expand { 2 } else { 4 };
        self.pair.resize(if expand { n * 4 } else { n * 8 }, 0);
        for i in 0..if expand { 1 } else { 2 } {
            let src = Image::descriptor(bus, regs, cpu.x[i], bpp as u64)?;
            if src.width < d.width
                || src.height < d.height
                || src.overlaps(&d)
                || (expand && src.base == d.base)
            {
                return None;
            }
            let out = &mut self.pair[i * n * bpp..(i + 1) * n * bpp];
            if src.pitch == (d.width * bpp) as u64 {
                read(bus, regs, src.base, out)?;
            } else {
                for (y, row) in out.chunks_exact_mut(d.width * bpp).enumerate() {
                    read(bus, regs, src.base + y as u64 * src.pitch, row)?;
                }
            }
        }
        if expand && self.pair[..n * 2].chunks_exact(2).any(|p| p[1] & 0x7c == 0x7c) {
            return None;
        }
        let mut gpu = false;
        if n >= 128 && self.min_gpu[op] != usize::MAX {
            self.since_probe[op] += 1;
            if n >= self.min_gpu[op] || self.since_probe[op] >= 8192 {
                self.since_probe[op] = 0;
                // With valid premultiplied color, the final add cannot
                // saturate. Use SIMD for malformed input to preserve QC.
                if expand
                    || self.pair[..n * 4]
                        .chunks_exact(4)
                        .all(|p| p[0] <= p[3] && p[1] <= p[3] && p[2] <= p[3])
                {
                    // SAFETY: the synchronous import has 4*n initialized
                    // bytes for expansion and 8*n for source-over.
                    let micros = unsafe { blend_over(self.pair.as_mut_ptr(), n, op as u32) };
                    gpu = micros != 0;
                    // Budget ~8 ns/pixel of avoided CPU work per GPU round trip.
                    // Periodically remeasure using an actual tile.
                    self.min_gpu[op] = if gpu {
                        (micros as usize).saturating_mul(128).clamp(128, LIMIT)
                    } else {
                        usize::MAX
                    };
                }
            }
        }
        let qc = if gpu {
            GPU.fetch_add(1, Ordering::Relaxed);
            false
        } else {
            LOCAL.fetch_add(1, Ordering::Relaxed);
            if expand {
                expand_half(&mut self.pair, n);
                false
            } else {
                let (f, b) = self.pair.split_at_mut(4 * n);
                simd(f, b, d.width)
            }
        };
        let mut offset = 0;
        for &(pa, len) in &self.writes {
            // Same fixed RAM range just verified above. No MMIO or fault
            // can appear halfway through the commit.
            bus.phys.ram_write(pa, &self.pair[offset..offset + len]).expect("preflighted RAM");
            offset += len;
        }
        Some(qc)
    }
}
pub(crate) fn translate(cpu: &mut Cpu, bus: &mut MmuBus<impl SysPhys>, entry: u64) {
    if cpu.pc != entry + 4 || !vetro_jit::sys::target(cpu, true, true).fp {
        return;
    }
    // These are normal ABI calls in the little-endian guest. The full
    // emulator handles other contexts or a nonstandard return address.
    if cpu.sys.sctlr_el1 & (1 << 24) != 0 || cpu.x[30] == 0 || cpu.x[30] & 3 != 0 || cpu.sp & 15 != 0 {
        return;
    }
    let regs = translation_regs(cpu);
    if let Some(qc) = SCRATCH.with(|s| s.borrow_mut().run(cpu, bus, &regs, entry)) {
        if qc {
            cpu.fpsr |= 1 << 27;
        }
        cpu.x[0] = 0;
        cpu.pc = cpu.x[30];
    }
}
