#![no_std]
use core::arch::wasm32::*;
#[panic_handler]
fn panic(_: &core::panic::PanicInfo)->!{unreachable()}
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

#[derive(Default)]
struct Tile {
    signature: u32,
    visits: u16,
    input: Vec<u8>,
    result: Vec<u8>,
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


#[unsafe(no_mangle)]
pub unsafe extern "C" fn verify(ptr:*mut u8,n:usize,w:usize)->u32 {
    let a=unsafe{core::slice::from_raw_parts_mut(ptr,n*8)};
    if w==0{expand_half(a,n);return 0;}
    let(f,b)=a.split_at_mut(n*4);
    simd(f,b,w) as u32
}
