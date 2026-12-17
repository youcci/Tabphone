//! QuartzCore's smooth merge of two packed signed distance fields.
//! Precompute the 16-bit depth domain and every pair of signed normal
//! components. The same immutable table works for every image and row.
use crate::half::half as h;

pub const ENTRIES: usize = 1 << 16;
pub(crate) const K: f32 = 129. / 16384.;

#[derive(Default, Clone, Copy)]
#[repr(C)]
pub struct Entry {
    pub(crate) distance: f32,
    product: f32,
    difference: f32,
    // Final signed depth, first normal, and second normal after interpolation.
    packed: u32,
}

fn normal(x: f32) -> u32 {
    h(x * 127.).clamp(-128., 127.) as i8 as u8 as u32
}
fn depth(x: f32) -> u32 {
    h(x * 127.) as i16 as u16 as u32
}

pub fn entry(i: usize) -> Entry {
    let distance = h(h(i as i16 as f32) * K);
    let u = h(i as i8 as f32 * K);
    let v = h((i >> 8) as i8 as f32 * K);
    let difference = h(v - u);
    let packed = depth(distance) | normal(u) << 16 | normal(h(u + difference)) << 24;
    Entry { distance, product: h(u * v), difference, packed }
}

// Emulate one half-precision fused operation. A binary32 rounding can
// change a tie. Retain the direction of the discarded bits in that case.
// u and difference are integer multiples of 2^-17 and |t| <= 1, so even
// the smallest product and the sum are exact in binary64.
fn interpolate(u: f32, difference: f32, t: f32) -> u32 {
    let exact = difference as f64 * t as f64 + u as f64;
    let x = exact as f32;
    let rounded = if x.abs() < 1. / 16384. {
        ((exact * 16777216.).round_ties_even() / 16777216.) as f32
    } else if x.to_bits() & 8191 == 4096 {
        let cmp = exact.abs().partial_cmp(&(x as f64).abs()).unwrap();
        h(f32::from_bits(x.to_bits().wrapping_add_signed(cmp as i32)))
    } else {
        h(x)
    };
    normal(rounded)
}

// The guest already has IOC, DZC, UFC and IXC set. A very narrow
// transition can additionally raise OFC in the half-precision division.
pub fn pixel(table: &[Entry], a: u32, b: u32, flags: &mut u32) -> u32 {
    let get = |i: u32| table[i as u16 as usize];
    let da = get(a);
    let db = get(b);
    let x = get(((a >> 16) & 255) | ((b >> 8) & 0xff00));
    let y = get((a >> 24) | ((b >> 16) & 0xff00));
    let dot = h(x.product + y.product);
    let width = h(h(0.5 - 0.5 * dot).clamp(0., 1.) * 12.);
    let delta = h(h(da.distance - db.distance) * 0.5);
    let t = if width == 0. {
        if delta == 0. {
            // Unordered half comparisons preserve NaN. FCVTZS returns
            // zero for the depth and FMAXNM chooses the lower bound.
            return 0x80800000;
        }
        if delta < 0. { 0. } else { 1. }
    } else {
        if delta.abs() >= width * 65520. {
            *flags |= 4;
        }
        // Both operands have at most 11 significant bits. A non-tie
        // quotient cannot round onto a half midpoint in binary32.
        h(h(delta / width) + 0.5).clamp(0., 1.)
    };
    if t == 0. {
        return (da.packed & 65535) | (x.packed & 0xff0000) | (y.packed & 0xff0000) << 8;
    }
    let diff = db.distance - da.distance;
    if t == 1. {
        // The intermediate subtraction is single precision even when
        // the weight clamps to one. Preserve any cancellation at zero.
        let z = h(diff + da.distance);
        let d = if z == db.distance { db.packed & 65535 } else { depth(z) };
        return d | (x.packed >> 24) << 16 | (y.packed & 0xff000000);
    }
    let curve = h(h(t * width) * h(t - 1.));
    let z = h(diff.mul_add(t, da.distance) + curve);
    let nx = interpolate(get((a >> 16) as i8 as u32).distance, x.difference, t);
    let ny = interpolate(get((a >> 24) as i8 as u32).distance, y.difference, t);
    depth(z) | nx << 16 | ny << 24
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merge_matches_arm64_pixels_and_cumulative_flags() {
        let table: Vec<_> = (0..ENTRIES).map(entry).collect();
        let mut seed = 0x12345678u32;
        let mut random = || {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            seed
        };
        // Golden checksum from the original 83 instructions in Vetro's
        // ARM interpreter. Include equal inputs, zero widths, tiny distances,
        // opposite extremes, and both sides of the interpolation boundary.
        let mut hash = 0xcbf29ce484222325u64;
        let mut overflows = 0;
        for j in 0..524288u32 {
            let a = (random() & 0xffff0000) | (j & 65535);
            let b = random();
            let (a, b) = match j >> 16 {
                0 => (a, b),
                1 => (a, (b & 0xffff0000) | ((j + b % 3073 - 1536) & 65535)),
                2 => (a, a),
                3 => (a, (a & 0xffff0000) | ((j + 1) & 65535)),
                4 => (0x7f000000 | (j & 65535), 0x7f000000 | (j & 65535)),
                5 => (0x7fff8000 | ((j & 255) << 16), 0x7f007fff | ((j & 65280) << 8)),
                _ => (a & 0xffff03ff, b & 0xffff03ff),
            };
            let mut flags = 0x800001b;
            let out = pixel(&table, a, b, &mut flags);
            overflows += (flags >> 2) & 1;
            for v in [out, flags] {
                hash = (hash ^ v as u64).wrapping_mul(0x100000001b3);
            }
        }
        assert_eq!(overflows, 2048);
        assert_eq!(hash, 0x48b4481f494833b8);
    }
}
