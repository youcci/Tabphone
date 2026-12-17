//! Browser translation of verified QuartzCore and vImage leaf operations.
//! No changes are made to guest code, signed images or page tables.
use crate::panel::read;
use std::arch::wasm32::*;
use std::cell::RefCell;
use std::sync::atomic::{AtomicU32, Ordering};
use vetro_cpu::sys::{AccessReq, SysBus, TranslationRegs};
use vetro_cpu::{Access, Cpu};
use vetro_jit::{
    SysPhys,
    sys::{
        QC_DISTANCE, QC_HALF_ROW, QC_LUMA, QC_MASK_AFFINE, QC_MASK_EDGE, QC_MASK_ROW, QC_MERGE, QC_MIX,
        QC_MODULATE, QC_RGB_AFFINE, QC_RGB_EDGE, QC_RGB_ROW, QC_TINT, RB_MATRIX, VIMAGE_EXPAND, VIMAGE_OVER,
        VIMAGE_PACK, translation_regs,
    },
};
use vetro_mmu::MmuBus;

#[link(wasm_import_module = "vetro_host")]
unsafe extern "C" {
    // Results replace the input (12 bytes per pixel including status for
    // a matrix job, 16 per merge entry, eight per tint, four otherwise). The buffer remains
    // unchanged if the GPU times out or the device is lost.
    pub(crate) fn blend_over(ptr: *mut u8, pixels: usize, op: u32) -> u32;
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
    fn overlaps(&self, dst: &Self, src_bpp: usize, dst_bpp: usize) -> bool {
        if self.base == dst.base && self.pitch == dst.pitch {
            return false;
        }
        let end = |img: &Self, bpp: usize| {
            img.base + img.pitch * (dst.height as u64 - 1) + (dst.width * bpp) as u64
        };
        self.base < end(dst, dst_bpp) && dst.base < end(self, src_bpp)
    }
}
#[derive(Default)]
struct Scratch {
    pair: Vec<u8>,
    writes: Vec<(u64, usize)>,
    // Calibrate on a real tile per core and revisit after a workload change.
    min_gpu: [usize; 8],
    since_probe: [u32; 8],
    cooldown: [u32; 8],
    rows: Vec<u8>,
    tiles: Vec<Tile>,
    verified: [Vec<u8>; 21],
    distance: crate::shape::Cache,
    tint: crate::tint::Tint,
    probe: Vec<u8>,
}
thread_local! {static SCRATCH:RefCell<Scratch>=RefCell::new(Scratch::default());}

impl Scratch {
    // All mappings are still checked for every invocation. Reuse an
    // earlier signature only after an exact byte comparison. Every
    // successful entry occupies its own slot for the life of this core.
    fn qualified(&mut self, bus: &mut impl SysBus, regs: &TranslationRegs, entry: u64) -> bool {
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

// Cache the physical spans of the destination only for the lifetime of the
// operation. Check every mapping before dispatch and commit only to RAM.
// The guest's TLB invalidation cannot finish until this core acknowledges it.
fn destination(
    bus: &mut MmuBus<impl SysPhys>,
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

// Fixed-point span sampling as performed by the QuartzCore color and
// coverage-mask leaves. Each packet stores four neighbors and two 8-bit
// fractions. Mask coverage is broadcast into all four channels.
const OVER: usize = 0;
const EXPAND: usize = 1;
const SAMPLE: usize = 2;
const PACK: usize = 3;
const MASK: usize = 4;
const SAMPLE_HALF: usize = 7;

#[derive(Default)]
struct Tile {
    signature: u32,
    visits: u16,
    input: Vec<u8>,
    result: Vec<u8>,
}
static MIXED: AtomicU32 = AtomicU32::new(0);
static MODULATED: AtomicU32 = AtomicU32::new(0);
#[unsafe(no_mangle)]
pub extern "C" fn vetro_composite_pixels() -> u64 {
    (u64::from(MODULATED.load(Ordering::Relaxed)) << 32) | u64::from(MIXED.load(Ordering::Relaxed))
}
// Compute invariant parts of the merge once per VM, never block on a
// GPU readback per span. Workers share the unchanging table in Wasm RAM.
static MERGE_GPU: AtomicU32 = AtomicU32::new(0);
static MERGE_LOCAL: AtomicU32 = AtomicU32::new(0);
#[unsafe(no_mangle)]
pub extern "C" fn vetro_merge_pixels() -> u64 {
    (u64::from(MERGE_GPU.load(Ordering::Relaxed)) << 32) | u64::from(MERGE_LOCAL.load(Ordering::Relaxed))
}
fn merge_table() -> &'static (Vec<crate::merge::Entry>, bool) {
    use crate::merge::{ENTRIES, Entry, entry};
    static TABLE: std::sync::OnceLock<(Vec<Entry>, bool)> = std::sync::OnceLock::new();
    TABLE.get_or_init(|| {
        const {
            assert!(size_of::<Entry>() == 16);
        }
        let mut data = vec![Entry::default(); ENTRIES];
        data[0].distance = crate::merge::K;
        // SAFETY: the first word supplies the scale. All four 32-bit
        // outputs per entry have valid representations for any bit pattern.
        let gpu = unsafe { blend_over(data.as_mut_ptr().cast::<u8>(), ENTRIES, 8) } != 0;
        if !gpu {
            for (i, slot) in data.iter_mut().enumerate() {
                *slot = entry(i);
            }
        }
        (data, gpu)
    })
}

const LUMA_LEAF: u64 = 0x1845bb5f8;
static LUMA_GPU: AtomicU32 = AtomicU32::new(0);
static LUMA_LOCAL: AtomicU32 = AtomicU32::new(0);
#[unsafe(no_mangle)]
pub extern "C" fn vetro_luma_pixels() -> u64 {
    (u64::from(LUMA_GPU.load(Ordering::Relaxed)) << 32) | u64::from(LUMA_LOCAL.load(Ordering::Relaxed))
}
fn luma_table() -> &'static (Vec<u32>, bool) {
    use crate::composite::{LUMA_ENTRIES, luma_weights};
    static TABLE: std::sync::OnceLock<(Vec<u32>, bool)> = std::sync::OnceLock::new();
    TABLE.get_or_init(|| {
        let mut data = vec![0u32; LUMA_ENTRIES];
        data[0] = 256;
        // SAFETY: the first word supplies the scale. The output is
        // exactly one u32 per table entry, with no guest data attached.
        let gpu = unsafe { blend_over(data.as_mut_ptr().cast::<u8>(), LUMA_ENTRIES, 9) } != 0;
        if !gpu {
            for (i, w) in data.iter_mut().enumerate() {
                *w = luma_weights(i as u32);
            }
        }
        (data, gpu)
    })
}

static DISTANCE_PIXELS: AtomicU32 = AtomicU32::new(0);
static DISTANCE_REUSED: AtomicU32 = AtomicU32::new(0);
#[unsafe(no_mangle)]
pub extern "C" fn vetro_distance_pixels() -> u64 {
    (u64::from(DISTANCE_PIXELS.load(Ordering::Relaxed)) << 32)
        | u64::from(DISTANCE_REUSED.load(Ordering::Relaxed))
}
static REUSED: AtomicU32 = AtomicU32::new(0);
static REUSED_PIXELS: AtomicU32 = AtomicU32::new(0);
#[unsafe(no_mangle)]
pub extern "C" fn vetro_tile_reuse() -> u64 {
    (u64::from(REUSED.load(Ordering::Relaxed)) << 32) | u64::from(REUSED_PIXELS.load(Ordering::Relaxed))
}

fn word(buf: &[u8], i: usize) -> u32 {
    u32::from_le_bytes(buf[i..i + 4].try_into().unwrap())
}
fn wide(buf: &[u8], i: usize) -> u64 {
    u64::from_le_bytes(buf[i..i + 8].try_into().unwrap())
}
// The QuartzCore helper repeats the ten mantissa bits to fill an f32.
// Ordinary IEEE half expansion would round some colors differently.
// The lookup covers positive finite components in [0,1).
const SPAN_BYTE: [u8; 0x3c00] = {
    let mut table = [0; 0x3c00];
    let mut h = 6u32 << 10;
    while h < 0x3c00 {
        let f = h & 1023;
        let sig = 0x800000 | f << 13 | f << 3 | f >> 7;
        // The FMA rounds 212.99999... up to 213 for just this input.
        table[h as usize] =
            if h == 0x3aaa { 213 } else { (((sig * 255 >> (37 - (h >> 10))) + 1) >> 1) as u8 };
        h += 1;
    }
    table
};

fn span_byte(h: u16) -> u8 {
    if h & 0x8000 != 0 {
        0
    } else if h >= 0x3c00 {
        255
    } else {
        SPAN_BYTE[h as usize]
    }
}

fn sample_half_local(data: &mut [u8]) {
    let count = data.len() / 36;
    // Compact forward into the existing BGRA8 packet format, then use
    // the same two SIMD rounding steps as for byte textures.
    for i in 0..count {
        for j in 0..4 {
            let at = i * 36 + j * 8;
            let out = i * 20 + j * 4;
            let byte = |k: usize| span_byte(u16::from_le_bytes([data[at + k], data[at + k + 1]]));
            let color = [byte(4), byte(2), byte(0), byte(6)];
            data[out..out + 4].copy_from_slice(&color);
        }
        data.copy_within(i * 36 + 32..i * 36 + 36, i * 20 + 16);
    }
    sample_local(&mut data[..20 * count]);
}

fn sample_local(data: &mut [u8]) {
    // Match the two signed rounding multiplies of the ARM64 leaf.
    // 255*128 fits in a signed halfword. Neither stage saturates.
    for i in 0..data.len() / 20 {
        let p = i * 20;
        let x = i16x8_splat(i16::from(data[p + 16]) << 7);
        let y = i16x8_splat(i16::from(data[p + 17]) << 7);
        // SAFETY: the first 16 bytes of every 20-byte packet exist.
        // Each 4-byte result ends before the next packet.
        let pixels = unsafe { v128_load(data.as_ptr().add(p).cast()) };
        let mix = |a, b, w| i16x8_add(a, i16x8_q15mulr_sat(i16x8_sub(b, a), w));
        let v = mix(u16x8_extend_low_u8x16(pixels), u16x8_extend_high_u8x16(pixels), y);
        let r = i16x8_shuffle::<4, 5, 6, 7, 0, 1, 2, 3>(v, v);
        let out = mix(v, r, x);
        let result = u32x4_extract_lane::<0>(u8x16_narrow_i16x8(out, out));
        data[4 * i..4 * i + 4].copy_from_slice(&result.to_le_bytes());
    }
}

// Binary32 to half, finite range only. Validate separately so a rejected
// value leaves the entire tile and the guest FPSR untouched.
fn half_word(x: u32) -> u16 {
    let sign = ((x >> 16) & 0x8000) as u16;
    let v = x & 0x7fffffff;
    let e = v >> 23;
    let mag = if e < 102 {
        0
    } else if e > 112 {
        (v - 0x38000000 + 4095 + ((v >> 13) & 1)) >> 13
    } else {
        let m = (v & 0x7fffff) | 0x800000;
        let k = 126 - e;
        (m + ((1 << (k - 1)) - 1) + ((m >> k) & 1)) >> k
    };
    sign | mag as u16
}
fn validate_f32(data: &[u8]) -> Option<bool> {
    let mut inexact = false;
    for b in data.chunks_exact(4) {
        let mag = word(b, 0) & 0x7fffffff;
        if mag > 0x477fe000 {
            return None;
        }
        let e = mag >> 23;
        if mag != 0 && e == 0 {
            return None;
        }
        inexact |=
            if e < 103 { mag != 0 } else { mag & ((1u32 << ((126u32.saturating_sub(e)).max(13))) - 1) != 0 };
    }
    Some(inexact)
}
fn pack_local(data: &mut [u8]) {
    for i in 0..data.len() / 4 {
        let bits = half_word(word(data, 4 * i));
        data[2 * i..2 * i + 2].copy_from_slice(&bits.to_le_bytes());
    }
}

struct Axis {
    first: i64,
    step: i64,
    last: i64,
    clamp: bool,
}
impl Axis {
    fn new(pos: u32, step: u32, bound: u32, clamp: bool, n: usize) -> Option<Self> {
        if bound > 0x7ffe_ffff {
            return None;
        }
        let first = pos as i32 as i64 - 32768;
        let step = step as i32 as i64;
        let end = first + (n as i64 - 1) * step;
        let last = i64::from(bound);
        if first.min(end) < i32::MIN as i64 || first.max(end) + 65536 > i32::MAX as i64 {
            return None;
        }
        if !clamp && (first.min(end) < 0 || first.max(end) + 65536 > last) {
            return None;
        }
        Some(Self { first, step, last, clamp })
    }
    fn at(&self, i: usize) -> (usize, usize, u8) {
        let a = self.first + self.step * i as i64;
        let limit = |v: i64| if self.clamp { v.clamp(0, self.last) } else { v };
        let lo = limit(a);
        ((lo >> 16) as usize, (limit(a + 65536) >> 16) as usize, (lo >> 8) as u8)
    }
}

// Two adjacent source rows always have different parity. Keep only a
// short run of texels for each, local to this span and its validated image.
#[derive(Clone, Copy)]
struct RowWindow {
    row: usize,
    left: usize,
    end: usize,
    data: [u8; 64],
}
impl Default for RowWindow {
    fn default() -> Self {
        Self { row: 0, left: 0, end: 0, data: [0; 64] }
    }
}
impl RowWindow {
    fn texels(
        &mut self,
        row: usize,
        l: usize,
        r: usize,
        bpp: usize,
        bounds: (usize, usize),
        run: i64,
        fetch: impl FnOnce(usize, &mut [u8]) -> Option<()>,
    ) -> Option<&[u8]> {
        if row != self.row || l < self.left || r >= self.end {
            let (left, end) = if run < 0 {
                ((r + 1).saturating_sub((-run) as usize).max(bounds.0), r + 1)
            } else {
                (l, (l + run as usize).min(bounds.1))
            };
            fetch(left * bpp, &mut self.data[..(end - left) * bpp])?;
            self.row = row;
            self.left = left;
            self.end = end;
        }
        Some(&self.data[(l - self.left) * bpp..(r + 1 - self.left) * bpp])
    }
}

impl Scratch {
    // Each CPU has its own bounded tile cache. A sampled signature only
    // chooses a slot. Every input byte, including weights, must match a
    // previous GPU result before reuse. No guest pointers survive a call.
    fn process(&mut self, op: usize, n: usize, width: usize) -> bool {
        let units = if op == PACK { n / 2 } else { n };
        let source_size = if op == EXPAND { n * 2 } else { self.pair.len() };
        let cacheable =
            (64..=if matches!(op, SAMPLE | MASK | SAMPLE_HALF) { 256 } else { 1024 }).contains(&n);
        let mut hot = false;
        let mut tile = None;
        if cacheable {
            if self.tiles.is_empty() {
                self.tiles.resize_with(8 * 256, Tile::default);
            }
            let mut k = source_size as u32;
            for j in [0, source_size / 4, source_size / 2, source_size * 3 / 4, source_size - 4] {
                k = (k ^ word(&self.pair, j)).wrapping_mul(0x9e3779b1).rotate_left(11);
            }
            let t = &mut self.tiles[op * 256 + (k >> 24) as usize];
            if t.signature == k {
                t.visits = t.visits.saturating_add(1);
                hot = t.visits >= 4;
                if t.input.as_slice() == &self.pair[..source_size] && t.result.len() == units * 4 {
                    self.pair[..units * 4].copy_from_slice(&t.result);
                    REUSED.fetch_add(1, Ordering::Relaxed);
                    REUSED_PIXELS.fetch_add(n as u32, Ordering::Relaxed);
                    return false;
                }
            } else {
                t.signature = k;
                t.visits = 1;
            }
            tile = Some(t);
        }
        if n >= 64 && self.min_gpu[op] != usize::MAX {
            self.since_probe[op] += 1;
            // Occasional hot-tile submissions can amortize readback
            // over repeated draws. Keep one-off small operations local.
            if n >= self.min_gpu[op]
                || self.since_probe[op] >= 8192
                || (hot && self.since_probe[op] >= self.cooldown[op])
            {
                self.since_probe[op] = 0;
                // Non-premultiplied input can set FPSR.QC on vector
                // saturation and must use the exact SIMD path instead.
                if op != OVER
                    || self.pair[..n * 4]
                        .chunks_exact(4)
                        .all(|p| p[0] <= p[3] && p[1] <= p[3] && p[2] <= p[3])
                {
                    if let Some(t) = tile.as_mut() {
                        t.input.clear();
                        t.input.extend_from_slice(&self.pair[..source_size]);
                        t.result.clear();
                    }
                    // SAFETY: packed jobs provide 8 bytes per output word
                    // for over/pack, 4 for expand, 20 for byte spans and 36 for half spans.
                    let micros = unsafe { blend_over(self.pair.as_mut_ptr(), units, op as u32) } as usize;
                    if micros != 0 {
                        self.min_gpu[op] = micros.saturating_mul(128).clamp(128, LIMIT);
                        self.cooldown[op] = micros.clamp(256, 8192) as u32;
                        if let Some(t) = tile {
                            t.result.extend_from_slice(&self.pair[..units * 4]);
                        }
                        GPU.fetch_add(1, Ordering::Relaxed);
                        return false;
                    }
                    self.min_gpu[op] = usize::MAX;
                }
            }
        }
        LOCAL.fetch_add(1, Ordering::Relaxed);
        match op {
            OVER => {
                let (f, b) = self.pair.split_at_mut(4 * n);
                return simd(f, b, width);
            }
            EXPAND => expand_half(&mut self.pair, n),
            PACK => pack_local(&mut self.pair),
            SAMPLE_HALF => sample_half_local(&mut self.pair),
            SAMPLE | MASK => sample_local(&mut self.pair),
            _ => unreachable!(),
        }
        false
    }

    fn resample(
        &mut self,
        cpu: &Cpu,
        bus: &mut MmuBus<impl SysPhys>,
        regs: &TranslationRegs,
        entry: u64,
    ) -> Option<u32> {
        // Verified call from the QuartzCore span dispatcher. These
        // leaves return void, consume w1 and advance the x2 pixel cursor.
        let n = cpu.x[1] as u32 as usize;
        if !(1..=4096).contains(&n) || cpu.x[30] != 0x1845afc8c || !self.qualified(bus, regs, entry) {
            return None;
        }
        let mask = matches!(entry, QC_MASK_ROW | QC_MASK_AFFINE | QC_MASK_EDGE);
        let edge = matches!(entry, QC_RGB_EDGE | QC_MASK_EDGE);
        let affine = matches!(entry, QC_RGB_AFFINE | QC_MASK_AFFINE);
        let mut params = [0; 68];
        read(bus, regs, cpu.x[0], &mut params)?;
        let mut img = [0; 40];
        read(bus, regs, wide(&params, 0), &mut img)?;
        let (base, pitch) = (wide(&img, 0), wide(&img, 16));
        let x = Axis::new(word(&params, 52), word(&params, 56), word(&img, 32), edge, n)?;
        let y = Axis::new(
            word(&params, 60),
            if affine { word(&params, 64) } else { 0 },
            word(&img, 36),
            edge,
            n,
        )?;
        self.span(bus, regs, (base, pitch), [x, y], cpu.x[2], n, if mask { MASK } else { SAMPLE })?;
        Some(0)
    }

    // At the last instruction of the prologue QuartzCore has already
    // loaded the transform. Read the actual saved registers and local
    // variables instead of rereading a possibly mutable descriptor.
    fn distance_row(
        &mut self,
        cpu: &mut Cpu,
        bus: &mut MmuBus<impl SysPhys>,
        regs: &TranslationRegs,
    ) -> Option<()> {
        let count = cpu.x[1];
        let addr = cpu.x[2];
        if !(16..=512).contains(&count)
            || addr & 3 != 0
            || addr >= (1 << 48) - 2048
            || cpu.sp >= (1 << 48) - 176
            || cpu.sp & 4095 > 4096 - 112
            || !self.qualified(bus, regs, QC_DISTANCE)
        {
            return None;
        }
        let mut frame = [0; 104];
        read(bus, regs, cpu.sp, &mut frame)?;
        let shape = crate::shape::Shape::from_guest(cpu, &frame)?;
        // The last guest iteration rewrites both temporary stack bytes.
        // Confirm that earlier writes cannot fault or alias the output.
        let scratch = bus
            .translate(regs, cpu.sp + 110, AccessReq { access: Access::Write, el: 0, aligned: false })
            .ok()?;
        if bus.phys.is_watched(scratch >> 12)
            || bus.phys.write_trapped(scratch >> 12)
            || !bus.phys.ram_prepare(scratch, 2)
        {
            return None;
        }
        let n = count as usize - 1;
        let img = Image { base: addr, pitch: 4 * n as u64, width: n, height: 1 };
        destination(bus, regs, &img, &mut self.writes, 4)?;
        let frame_base = scratch - 110;
        if self.writes.iter().any(|&(pa, len)| pa < frame_base + 112 && frame_base < pa + len as u64) {
            return None;
        }
        self.pair.resize(n * 4, 0);
        let (end, reused) = self.distance.render(shape, cpu.v[3] as u64, &mut self.pair)?;
        self.commit(bus);
        // Keep the last iteration on ARM for the final condition codes,
        // scratch registers, temporary stack stores and return sequence.
        cpu.x[1] = 1;
        cpu.x[2] += 4 * n as u64;
        cpu.v[3] = u128::from(end);
        DISTANCE_PIXELS.fetch_add(n as u32, Ordering::Relaxed);
        if reused {
            DISTANCE_REUSED.fetch_add(n as u32, Ordering::Relaxed);
        }
        LOCAL.fetch_add(1, Ordering::Relaxed);
        Some(())
    }
    // Both calls start with CBZ, already executed by the interpreter.
    // Stage disjoint source rows before exposing any result. Keep the
    // last pixel in the guest so it sets every live register and flag.
    fn composite_row(
        &mut self,
        cpu: &mut Cpu,
        bus: &mut MmuBus<impl SysPhys>,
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
    // MOV X22, X0 has just copied the destination. The loop calls a
    // separate leaf for each pixel, staging one word at SP+4. Validate
    // both executable mappings and the exact code before replacing calls.
    fn luma_row(
        &mut self,
        cpu: &mut Cpu,
        bus: &mut MmuBus<impl SysPhys>,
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
        let translate = |bus: &mut MmuBus<_>, va, access| {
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
    // The guest merges the second field into the first in-place. Only
    // intercept this caller, width and FP environment. Leave the final
    // iteration on ARM to set the temporary registers, stack and NZCV.
    fn merge_row(
        &mut self,
        cpu: &mut Cpu,
        bus: &mut MmuBus<impl SysPhys>,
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

    fn half_row(
        &mut self,
        cpu: &mut Cpu,
        bus: &mut MmuBus<impl SysPhys>,
        regs: &TranslationRegs,
    ) -> Option<()> {
        let count = cpu.x[20];
        if !(3..=4096).contains(&count)
            || cpu.x[30] != 0x1845afc8c
            || cpu.x[1] != count
            || cpu.x[19] != cpu.x[2]
            || cpu.sp < 80
            || cpu.sp >= (1 << 48) - 160
            || cpu.x[29] != cpu.sp + 144
            || cpu.fpcr != 0
            || cpu.fpsr & 0x18 != 0x18
            || !self.qualified(bus, regs, 0x1845a3258)
            || !self.qualified(bus, regs, 0x1845ba5c8)
            || !self.qualified(bus, regs, 0x1845655cc)
        {
            return None;
        }
        let mut shifts = [0; 8];
        let mut saved = [0; 40];
        read(bus, regs, 0x1846fcfd8, &mut shifts)?;
        read(bus, regs, cpu.sp, &mut saved)?;
        if wide(&shifts, 0) != 0x1000000008
            || word(&saved, 4) != word(&saved, 16).wrapping_sub(32768)
            || word(&saved, 8) != word(&saved, 20).wrapping_sub(32768)
        {
            return None;
        }
        let n = count as usize - 1;
        let x = Axis::new(cpu.x[25] as u32, word(&saved, 0), word(&saved, 20), true, n)?;
        let y = Axis::new(cpu.x[27] as u32, word(&saved, 12), word(&saved, 16), true, n)?;
        let (base, pitch) = (wide(&saved, 32), wide(&saved, 24));
        let end = base.checked_add(pitch.checked_mul((y.last as u64 >> 16) + 1)?)?;
        let dst = cpu.x[19];
        let stack = cpu.sp - 80..cpu.sp + 160;
        if (base < stack.end && stack.start < end)
            || (dst < stack.end && stack.start < dst.checked_add(count * 4)?)
        {
            return None;
        }
        self.span(bus, regs, (base, pitch), [x, y], dst, n, SAMPLE_HALF)?;
        // Execute the last iteration and the normal epilogue in the guest.
        // This preserves the final SIMD registers, temporary stack stores,
        // comparison flags and authentication sequence.
        cpu.x[19] += 4 * n as u64;
        cpu.x[20] = 1;
        for (reg, step) in [(25, word(&saved, 0)), (27, word(&saved, 12))] {
            cpu.x[reg] = u64::from((cpu.x[reg] as u32).wrapping_add(step.wrapping_mul(n as u32)));
        }
        Some(())
    }

    #[allow(clippy::too_many_arguments)]
    fn span(
        &mut self,
        bus: &mut MmuBus<impl SysPhys>,
        regs: &TranslationRegs,
        (base, pitch): (u64, u64),
        [x, y]: [Axis; 2],
        dst: u64,
        n: usize,
        op: usize,
    ) -> Option<()> {
        let mask = op == MASK;
        let half = op == SAMPLE_HALF;
        let bpp = if mask {
            1
        } else if half {
            8
        } else {
            4
        };
        let packet = if half { 36 } else { 20 };
        let src_len = (y.last as u64 >> 16) + 1;
        if base == 0
            || pitch > 1 << 24
            || pitch < ((x.last as u64 >> 16) + 1) * bpp as u64
            || base.checked_add(src_len * pitch)? > 1 << 48
        {
            return None;
        }
        if dst == 0
            || dst.checked_add(4 * n as u64)? > 1 << 48
            || (dst < base + src_len * pitch && base < dst + 4 * n as u64)
        {
            return None;
        }
        let d = Image { base: dst, pitch: 4 * n as u64, width: n, height: 1 };
        destination(bus, regs, &d, &mut self.writes, 4)?;
        self.pair.resize(n * packet, 0);
        let a = x.at(0);
        let b = x.at(n - 1);
        let left = a.0.min(b.0);
        let end = a.1.max(b.1) + 1;
        let mut lines = [RowWindow::default(); 2];
        let mut bytes = 0;
        let mut run = 2;
        if y.step == 0 {
            bytes = (end - left) * bpp;
            if bytes > 65536 {
                return None;
            }
            self.rows.resize(2 * bytes, 0);
            let (top, bottom, _) = y.at(0);
            for (j, row) in [top, bottom].into_iter().enumerate() {
                read(
                    bus,
                    regs,
                    base + row as u64 * pitch + (left * bpp) as u64,
                    &mut self.rows[j * bytes..(j + 1) * bytes],
                )?;
            }
        } else {
            // Prefetch along the direction of travel. Steep transforms
            // change rows rapidly, so avoid reading a full window there.
            run = (2 + 2 * x.step.abs() / y.step.abs()).min(8);
            if x.step < 0 {
                run = -run;
            }
        }
        for (i, p) in self.pair.chunks_exact_mut(packet).enumerate() {
            let (l, r, fx) = x.at(i);
            let (t, b, fy) = y.at(i);
            for (j, row) in [t, b].into_iter().enumerate() {
                let s = if bytes != 0 {
                    let k = j * bytes + (l - left) * bpp;
                    &self.rows[k..k + (r - l + 1) * bpp]
                } else {
                    lines[row & 1].texels(row, l, r, bpp, (left, end), run, |offset, buf| {
                        read(bus, regs, base + row as u64 * pitch + offset as u64, buf)
                    })?
                };
                let k = j * 8;
                if half {
                    let right = (r - l) * 8;
                    let a = wide(s, 0);
                    let b = wide(s, right);
                    // Preserve NaN and infinity handling in the guest.
                    for z in [a, b] {
                        for shift in [0, 16, 32, 48] {
                            if (z >> shift) & 0x7c00 == 0x7c00 {
                                return None;
                            }
                        }
                    }
                    p[2 * k..2 * k + 8].copy_from_slice(&a.to_le_bytes());
                    p[2 * k + 8..2 * k + 16].copy_from_slice(&b.to_le_bytes());
                } else if mask {
                    p[k..k + 4].fill(s[0]);
                    p[k + 4..k + 8].fill(s[r - l]);
                } else {
                    p[k..k + 4].copy_from_slice(&s[..4]);
                    p[k + 4..k + 8].copy_from_slice(&s[(r - l) * 4..]);
                }
            }
            p[packet - 4..].copy_from_slice(&[fx, fy, 0, 0]);
        }
        self.process(op, n, n);
        self.commit(bus);
        Some(())
    }

    // The verified caller allocates separate scratch space on the stack.
    // Leave the last colored pixel and any trailing clear pixels to the
    // guest. Its real loop sets the final scratch registers, NZCV and PC.
    fn tint_row(
        &mut self,
        cpu: &mut Cpu,
        bus: &mut MmuBus<impl SysPhys>,
        regs: &TranslationRegs,
    ) -> Option<()> {
        let [dst, src, len, coefficients] = [cpu.x[0], cpu.x[1], cpu.x[2], cpu.x[3]];
        if cpu.fpcr != 0
            || cpu.fpsr & 0x18 != 0x18
            || cpu.x[30] != 0x1845b391c
            || !(3..=4096).contains(&len)
            || dst != cpu.sp
            || dst == 0
            || src == 0
            || coefficients == 0
            || cpu.x[22] != src
            || cpu.x[20] != len
            || cpu.x[19] != coefficients
            || !self.qualified(bus, regs, QC_TINT)
        {
            return None;
        }
        let end = dst.checked_add(len * 4)?;
        if end > 1 << 48 {
            return None;
        }
        for (addr, bytes) in [(src, len * 4), (coefficients, 80)] {
            if addr < end && addr.checked_add(bytes)? > dst {
                return None;
            }
        }
        // The inverse of 255 and the two component shifts live in
        // separate constant pages. Revalidate them on each call.
        let mut constant = [0; 4];
        let mut shifts = [0; 8];
        let mut m = [0; 80];
        read(bus, regs, 0x1846fe8a0, &mut constant)?;
        read(bus, regs, 0x1846fc8f8, &mut shifts)?;
        if u32::from_le_bytes(constant) != 0x3b808081 || u64::from_le_bytes(shifts) != 0x800000010 {
            return None;
        }
        read(bus, regs, coefficients, &mut m)?;
        if !self.tint.select(&m) {
            return None;
        }
        self.rows.resize(len as usize * 4, 0);
        read(bus, regs, src, &mut self.rows)?;
        let n = self.rows.chunks_exact(4).rposition(|p| p[3] != 0).unwrap_or(len as usize - 1);
        if n < 2 {
            return None;
        }
        let img = Image { base: dst, pitch: n as u64 * 4, width: n, height: 1 };
        destination(bus, regs, &img, &mut self.writes, 4)?;
        self.pair.resize((80 + 4 * n).max(8 * n), 0);
        // Submission includes a blocking readback. Populate the cache
        // with large spans and amortize that wait over subsequent rows.
        let mut gpu = false;
        if self.tint.cooldown != 0 {
            self.tint.cooldown -= 1;
        } else if n >= 128 {
            for (p, c) in self.pair[..80].chunks_exact_mut(4).zip(self.tint.fixed) {
                p.copy_from_slice(&c.to_le_bytes());
            }
            self.pair[80..80 + 4 * n].copy_from_slice(&self.rows[..4 * n]);
            // SAFETY: the pair allocation covers both the input (20
            // coefficients plus n colors) and 2n output words. The
            // original source remains in rows on failure or uncertainty.
            let us = unsafe { blend_over(self.pair.as_mut_ptr(), n, 6) } as usize;
            gpu = us != 0;
            self.tint.cooldown = if gpu { us.clamp(256, 4096) } else { 4096 };
        }
        for i in 0..n {
            let p = word(&self.rows, 4 * i);
            let result =
                if gpu && word(&self.pair, 4 * (n + i)) == 0 { Some(word(&self.pair, 4 * i)) } else { None };
            self.pair[4 * i..4 * i + 4].copy_from_slice(&self.tint.pixel(p, result).to_le_bytes());
        }
        self.commit(bus);
        cpu.x[0] += n as u64 * 4;
        cpu.x[1] += n as u64 * 4;
        cpu.x[2] -= n as u64;
        if gpu {
            GPU.fetch_add(1, Ordering::Relaxed);
        } else {
            LOCAL.fetch_add(1, Ordering::Relaxed);
        }
        Some(())
    }

    // RenderBox's in-place, 128 x 128 tiled RGBAh matrix worker. Each
    // pixel starts at a four-channel bias and accumulates four weighted
    // columns, rounding to half after every fused multiply-add.
    fn matrix(
        &mut self,
        cpu: &mut Cpu,
        bus: &mut MmuBus<impl SysPhys>,
        regs: &TranslationRegs,
    ) -> Option<()> {
        if cpu.fpcr != 0 || cpu.x[30] != 0x1aef8bfcc || !self.qualified(bus, regs, RB_MATRIX) {
            return None;
        }
        let mut job = [0; 32];
        read(bus, regs, cpu.x[0], &mut job)?;
        let (ctx, width, height, columns) = (wide(&job, 0), wide(&job, 8), wide(&job, 16), wide(&job, 24));
        // The first LDP has executed. Require agreement with both loads.
        if cpu.x[13] != height
            || cpu.x[8] != columns
            || columns == 0
            || width > 16384
            || height > 4096
            || columns != width.div_ceil(128)
            || cpu.x[1] >= columns * height.div_ceil(128)
        {
            return None;
        }
        let mut context = [0; 16];
        read(bus, regs, ctx, &mut context)?;
        let (src, coefficients) = (wide(&context, 0), wide(&context, 8));
        let full = Image::descriptor(bus, regs, src, 8)?;
        if full.width as u64 != width || full.height as u64 != height {
            return None;
        }
        let x = cpu.x[1] % columns * 128;
        let y = cpu.x[1] / columns * 128;
        let tile = Image {
            base: full.base + y * full.pitch + x * 8,
            pitch: full.pitch,
            width: (width - x).min(128) as usize,
            height: (height - y).min(128) as usize,
        };
        let n = tile.width * tile.height;
        let end = tile.base + tile.pitch * (tile.height - 1) as u64 + 8 * tile.width as u64;
        for (addr, len) in [(cpu.x[0], 32), (ctx, 16), (src, 32), (coefficients, 40)] {
            if addr == 0 || addr < end && addr.checked_add(len)? > tile.base {
                return None;
            }
        }
        let bytes = 8 * n;
        self.pair.resize((40 + bytes).max(12 * n), 0);
        read(bus, regs, coefficients, &mut self.pair[..40])?;
        for (i, row) in self.pair[40..40 + bytes].chunks_exact_mut(tile.width * 8).enumerate() {
            read(bus, regs, tile.base + tile.pitch * i as u64, row)?;
        }
        if self.pair[..40 + bytes].chunks_exact(2).any(|p| p[1] & 0x7c == 0x7c) {
            return None;
        }
        destination(bus, regs, &tile, &mut self.writes, 8)?;
        let last = wide(&self.pair, 40 + bytes - 8);
        let col2 = wide(&self.pair, 16);
        let col3 = wide(&self.pair, 24);
        // SAFETY: pair has room for both inputs and results. The existing
        // bridge copies it synchronously. A failed operation does not
        // modify the CPU or image, so execution can resume after the LDP.
        if unsafe { blend_over(self.pair.as_mut_ptr(), n, 5) } == 0 {
            return None;
        }
        let flags = self.pair[bytes..12 * n].chunks_exact(4).fold(0, |f, b| f | word(b, 0));
        if flags & !0x18 != 0 {
            return None;
        }
        self.commit(bus);
        // Reproduce the worker's final iteration, including register
        // aliases and the final row comparison, before returning.
        let bottom = y + tile.height as u64;
        cpu.x[0] = coefficients;
        cpu.x[8..=17].copy_from_slice(&[
            width,
            tile.width as u64,
            bottom,
            bottom,
            x,
            ctx,
            src,
            end - 8 * tile.width as u64,
            tile.width as u64,
            0,
        ]);
        cpu.v[..4].copy_from_slice(&[
            last as u128,
            col2 as u128,
            col3 as u128,
            wide(&self.pair, bytes - 8) as u128,
        ]);
        cpu.set_flags(false, true, true, false);
        cpu.fpsr |= flags;
        cpu.pc = cpu.x[30];
        GPU.fetch_add(1, Ordering::Relaxed);
        Some(())
    }

    fn run(
        &mut self,
        cpu: &Cpu,
        bus: &mut MmuBus<impl SysPhys>,
        regs: &TranslationRegs,
        entry: u64,
    ) -> Option<u32> {
        let op = match entry {
            VIMAGE_OVER => OVER,
            VIMAGE_EXPAND => EXPAND,
            VIMAGE_PACK => PACK,
            _ => return self.resample(cpu, bus, regs, entry),
        };
        let unary = op != OVER;
        let dst_bpp = if op == PACK { 2 } else { 4 };
        let d = Image::descriptor(bus, regs, cpu.x[if unary { 1 } else { 2 }], dst_bpp as u64)?;
        let n = d.width * d.height;
        if n > LIMIT
            || d.height as u64 != cpu.x[8]
            || (unary && d.width as u64 != cpu.x[9])
            || !self.qualified(bus, regs, entry)
        {
            return None;
        }
        if op == PACK {
            // The guest uses a signed exponent-to-bias table and a
            // reciprocal scaling pair. Only substitute this exact case.
            if n % 2 != 0 || cpu.fpcr != 0 || cpu.v[0] as u32 != 0x77800000 || cpu.v[1] as u32 != 0x07800000 {
                return None;
            }
            if !self.qualified(bus, regs, 0x247d1c4f0) {
                return None;
            }
        }
        destination(bus, regs, &d, &mut self.writes, dst_bpp)?;
        let bpp = if op == EXPAND { 2 } else { 4 };
        self.pair.resize(if unary { n * 4 } else { n * 8 }, 0);
        for i in 0..if unary { 1 } else { 2 } {
            let src = Image::descriptor(bus, regs, cpu.x[i], bpp as u64)?;
            if src.width < d.width
                || src.height < d.height
                || src.overlaps(&d, bpp, dst_bpp)
                || (unary && src.base == d.base)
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
        if op == EXPAND && self.pair[..n * 2].chunks_exact(2).any(|p| p[1] & 0x7c == 0x7c) {
            return None;
        }
        let inexact = op == PACK && validate_f32(&self.pair)?;
        // Single-row QuartzCore source-over call on 24B156. Snapshot
        // samples now, before either CPU or GPU replaces the foreground.
        if op == OVER && cpu.x[30] == 0x1845b07b0 && d.height == 1 && (8..=256).contains(&d.width) {
            crate::backdrop::observe(&self.writes, &self.pair);
        }
        let qc = self.process(op, n, d.width);
        self.commit(bus);
        Some((u32::from(qc) << 27) | (u32::from(inexact) << 4))
    }
    fn commit(&self, bus: &mut MmuBus<impl SysPhys>) {
        let mut offset = 0;
        for &(pa, len) in &self.writes {
            // Same fixed RAM range just verified above. No MMIO or fault
            // can appear halfway through the commit.
            bus.phys.ram_write(pa, &self.pair[offset..offset + len]).expect("preflighted RAM");
            offset += len;
        }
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
    // Unsupported alignment checks stay on the original guest path.
    if regs.sctlr & 2 != 0 {
        return;
    }
    if matches!(entry, QC_MODULATE | QC_MIX) {
        SCRATCH.with(|s| s.borrow_mut().composite_row(cpu, bus, &regs, entry));
        return;
    }
    if entry == QC_LUMA {
        SCRATCH.with(|s| s.borrow_mut().luma_row(cpu, bus, &regs));
        return;
    }
    if entry == QC_MERGE {
        SCRATCH.with(|s| s.borrow_mut().merge_row(cpu, bus, &regs));
        return;
    }
    if entry == QC_DISTANCE {
        SCRATCH.with(|s| s.borrow_mut().distance_row(cpu, bus, &regs));
        return;
    }
    if entry == QC_HALF_ROW {
        SCRATCH.with(|s| s.borrow_mut().half_row(cpu, bus, &regs));
        return;
    }
    if entry == QC_TINT {
        SCRATCH.with(|s| s.borrow_mut().tint_row(cpu, bus, &regs));
        return;
    }
    if entry == RB_MATRIX {
        SCRATCH.with(|s| s.borrow_mut().matrix(cpu, bus, &regs));
        return;
    }
    if let Some(status) = SCRATCH.with(|s| s.borrow_mut().run(cpu, bus, &regs, entry)) {
        cpu.fpsr |= status;
        if matches!(entry, VIMAGE_OVER | VIMAGE_EXPAND | VIMAGE_PACK) {
            cpu.x[0] = 0;
        } else {
            cpu.x[2] += 4 * (cpu.x[1] as u32 as u64);
            cpu.x[1] = 0;
            if entry == QC_MASK_ROW {
                cpu.set_flags(false, true, true, false);
            }
        }
        cpu.pc = cpu.x[30];
    }
}
