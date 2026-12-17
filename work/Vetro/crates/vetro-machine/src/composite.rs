//! Two short, synchronous QuartzCore pixel operations. Each channel uses
//! a multiplier in 1..=256. Truncation after multiplication is intentional.
#[cfg(target_arch = "wasm32")]
use core::arch::wasm32::*;

pub fn modulate(row: &mut [u8], color: u32) {
    let c = color.to_le_bytes().map(|x| u16::from(x) + 1);
    #[cfg(target_arch = "wasm32")]
    {
        let factor = u16x8(c[0], c[1], c[2], c[3], c[0], c[1], c[2], c[3]);
        let scale = |v| u16x8_shr(i16x8_mul(v, factor), 8);
        for p in row.chunks_exact_mut(16) {
            // SAFETY: p contains exactly four unaligned 32-bit pixels.
            unsafe {
                let v = v128_load(p.as_ptr().cast());
                let lo = scale(u16x8_extend_low_u8x16(v));
                let hi = scale(u16x8_extend_high_u8x16(v));
                v128_store(p.as_mut_ptr().cast(), u8x16_narrow_i16x8(lo, hi));
            }
        }
    }
    let start = if cfg!(target_arch = "wasm32") { row.len() & !15 } else { 0 };
    for (i, p) in row[start..].iter_mut().enumerate() {
        *p = ((u16::from(*p) * c[i & 3]) >> 8) as u8;
    }
}

pub fn mix(row: &mut [u8], other: &[u8], mask: &[u8]) {
    assert_eq!(row.len(), other.len());
    assert_eq!(row.len(), mask.len());
    #[cfg(target_arch = "wasm32")]
    {
        for ((p, q), m) in row.chunks_exact_mut(16).zip(other.chunks_exact(16)).zip(mask.chunks_exact(16)) {
            // SAFETY: the three disjoint slices each have exactly 16 bytes.
            unsafe {
                let a = v128_load(p.as_ptr().cast());
                let b = v128_load(q.as_ptr().cast());
                let z = v128_load(m.as_ptr().cast());
                let w = i8x16_shuffle::<3, 3, 3, 3, 7, 7, 7, 7, 11, 11, 11, 11, 15, 15, 15, 15>(z, z);
                let lerp = |x, y, t| {
                    let k = i16x8_add(t, i16x8_splat(1));
                    // Intermediate signed differences can wrap in 16 bits.
                    // The final weighted sum is always in 0..=65280.
                    let d = i16x8_mul(i16x8_sub(y, x), k);
                    u16x8_shr(i16x8_add(i16x8_shl(x, 8), d), 8)
                };
                let lo =
                    lerp(u16x8_extend_low_u8x16(a), u16x8_extend_low_u8x16(b), u16x8_extend_low_u8x16(w));
                let hi =
                    lerp(u16x8_extend_high_u8x16(a), u16x8_extend_high_u8x16(b), u16x8_extend_high_u8x16(w));
                v128_store(p.as_mut_ptr().cast(), u8x16_narrow_i16x8(lo, hi));
            }
        }
    }
    let start = if cfg!(target_arch = "wasm32") { row.len() & !15 } else { 0 };
    for i in start..row.len() {
        let w = u16::from(mask[i | 3]) + 1;
        row[i] = ((u16::from(row[i]) * (256 - w) + u16::from(other[i]) * w) >> 8) as u8;
    }
}

#[test]
fn packed_color_and_mask_rounding() {
    // Packed integer operations used by the ARM64 reference loop.
    for t in 0..=255u32 {
        let mut row = 0xff007f80u32.to_le_bytes();
        let other = 0x00ff807fu32.to_le_bytes();
        let mask = [0xff, 0x80, 0, t as u8];
        mix(&mut row, &other, &mask);
        let packed = |a: u32, b: u32| {
            let d = b.wrapping_sub(a).wrapping_mul(t + 1);
            a.wrapping_add(d >> 8) & 0x00ff00ff
        };
        let expected = packed(0x000080, 0xff007f) | (packed(0xff007f, 0x000080) << 8);
        assert_eq!(u32::from_le_bytes(row), expected);
        let mut row = [0, 255, t as u8, 255];
        modulate(&mut row, 0xff80_00ff);
        assert_eq!(row, [0, 0, (t * 129 >> 8) as u8, 255]);
    }
}

// The low byte selects the background luma, the high byte the source
// alpha. Each square and multiply truncates separately, as on ARM64.
pub const LUMA_ENTRIES: usize = 256 * 256;
pub fn luma_weights(i: u32) -> u32 {
    let curve = |x: u32| (x * x + x) >> 8;
    let coverage = curve(curve(i & 255)) + 1;
    let inverse = 256 - (((i >> 8) * coverage) >> 8);
    coverage | (inverse << 16)
}

// Use four independent 16-bit lanes. Reassemble the two byte pairs
// before adding, preserving carries even for non-premultiplied inputs.
pub fn luma_pixel(background: u32, source: u32, table: &[u32]) -> (u32, u32, u64) {
    let y =
        (54 * ((background >> 16) & 255) + 183 * ((background >> 8) & 255) + 19 * (background & 255)) >> 8;
    let weights = table[(y | ((source >> 16) & 0xff00)) as usize];
    let scale = |p: u32, k: u32| {
        const MASK: u64 = 0x00ff_00ff_00ff_00ff;
        let x = u64::from(p);
        let lanes = (x | (x << 24)) & MASK;
        let q = (lanes * u64::from(k) >> 8) & MASK;
        ((q | (q >> 24)) as u32, q >> 24)
    };
    let (fore, _) = scale(source, weights & 65535);
    let (back, high) = scale(background, weights >> 16);
    (fore.wrapping_add(back), fore, high)
}

#[test]
fn luma_blend_matches_each_integer_rounding_step() {
    let table: Vec<_> = (0..LUMA_ENTRIES as u32).map(luma_weights).collect();
    // Independent byte-wise reference including non-premultiplied inputs.
    let reference = |bg: u32, src: u32| {
        let [b, g, r, _] = bg.to_le_bytes().map(u32::from);
        let mut y = (19 * b + 183 * g + 54 * r) / 256;
        for _ in 0..2 {
            y = (y * y + y) / 256;
        }
        let fg = src.to_le_bytes().map(|x| (u32::from(x) * (y + 1) / 256) as u8);
        let back = bg.to_le_bytes().map(|x| (u32::from(x) * (256 - u32::from(fg[3])) / 256) as u8);
        let fore = u32::from_le_bytes(fg);
        let last = u64::from(back[1]) << 8 | u64::from(back[3]) << 24;
        (u32::from_le_bytes(back).wrapping_add(fore), fore, last)
    };
    for i in 0..65536u32 {
        let gray = 0x01010101 * (i & 255);
        let rgb = i.wrapping_mul(0x9e3779b9);
        let src = (i << 16 & 0xff000000) | (rgb & 0xffffff);
        for bg in [gray, rgb.rotate_left(11), !rgb] {
            assert_eq!(luma_pixel(bg, src, &table), reference(bg, src));
        }
    }
}
