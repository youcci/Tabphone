//! QuartzCore distance and normal spans for an unrotated continuous corner.
//! Restrict the calculation to the default FP mode with cumulative invalid,
//! divide-by-zero, underflow and inexact flags already set. All intermediate
//! magnitudes must stay in range. Reject an entire span on any exception.
use vetro_cpu::{Cpu, simd::fp};

// Round a bounded value to binary16, then widen to binary32. Adding 2^-1
// gives the same 2^-24 spacing for subnormals, including halfway cases.
#[inline]
fn half(x: f32) -> f32 {
    let a = x.abs();
    if a < 1. / 16384. {
        return ((a + 0.5) - 0.5).copysign(x);
    }
    let bits = x.to_bits();
    f32::from_bits((bits + 0xfff + ((bits >> 13) & 1)) & !8191)
}

// The ARM estimate and two FRSQRTS refinements. The multiply inside
// FRSQRTS needs a single rounding. Both inputs have 24 or fewer bits and
// their product is near one, so the intermediate is exact in binary64.
fn inverse_length(sq: f32) -> Option<f32> {
    if !(1e-20..1e16).contains(&sq) {
        return None;
    }
    let bits = sq.to_bits();
    let exp = bits >> 23;
    let index = (256 | ((bits >> 15) & 255)) >> (exp & 1);
    let fraction = (fp::unsigned_rsqrt_estimate(index << 23) >> 23) & 255;
    let mut y = f32::from_bits(((380 - exp) >> 1) << 23 | fraction << 15);
    for _ in 0..2 {
        let factor = ((3. - f64::from(sq) * f64::from(y * y)) * 0.5) as f32;
        y *= factor;
    }
    Some(y)
}

// Squared length of a normalized half vector stays very close to one.
// Build the small refinement table once with the CPU reference routines.
fn normalization() -> [f32; 64] {
    std::array::from_fn(|i| {
        let bits = 0x3be0 + i as u64;
        let mut ctx = fp::Ctx::new(0);
        let mut y = fp::rsqrt_estimate(fp::H, bits, &mut ctx);
        for _ in 0..2 {
            let square = fp::mul(fp::H, y, y, &mut ctx);
            let factor = fp::step_fused(fp::H, bits, square, true, &mut ctx);
            y = fp::mul(fp::H, factor, y, &mut ctx);
        }
        f32::from_bits((y as u32 + 0x1c000) << 13)
    })
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Shape {
    extent: [f32; 2],
    inset: f32,
    offset: f32,
    scale: f32,
    radius: f32,
    weights: [f32; 2],
    step: f32,
}
impl Shape {
    pub fn from_guest(cpu: &Cpu, stack: &[u8; 104]) -> Option<Self> {
        // The checked path has no clamping of source coordinates (V23),
        // no radial mix (stack + 16) and an identity normal transform.
        if cpu.fpcr != 0
            || cpu.fpsr & 0x1b != 0x1b
            || cpu.x[8..11] != [0x57f0, 0xffff8000, 0x7fff]
            || ![
                (9, 0x3fc3ab4b3fc3ab4b),
                (10, 0xbf075697bf075697),
                (11, 0x3eb11136),
                (12, 0x3f277765),
                (13, 0xd800d800),
                (14, 0),
                (15, 0x57f057f0),
                (21, 0x3f800000),
                (23, 0),
                (25, 0),
                (26, 0xbf800000),
                (27, 0xc049fc11),
                (28, 0x3f6d11e0),
                (29, 0x406909c0),
                (30, 0xbfa24ecf),
                (31, 0xbe897ce5),
            ]
            .into_iter()
            .all(|(i, k)| cpu.v[i] as u64 == k)
            || stack[16..32] != [0; 16]
            || stack[40..48] != [0; 8]
            || stack[68..80] != [0; 12]
        {
            return None;
        }
        let s = |i: usize| f32::from_le_bytes(stack[i..i + 4].try_into().unwrap());
        let x = f32::from_bits(cpu.v[4] as u32);
        let y = f32::from_bits((cpu.v[4] >> 32) as u32);
        let offset = s(64);
        let scale = s(8);
        let inset = s(48);
        if !(0.125..=2048.).contains(&x)
            || !(0.125..=2048.).contains(&y)
            || !(0.001..=8.).contains(&s(4))
            || !(0.001..=8.).contains(&scale)
            || !(0.125..=256.).contains(&offset)
            || !(0.125..=256.).contains(&inset)
            || !(0.0..=1.).contains(&s(60))
            || !(0.0..=1.).contains(&s(84))
            || !(0.0..=8.).contains(&s(96))
            || s(100).to_bits() != 0
            || s(88) != 0.
            || s(92) != 0.
            || scale != s(12)
            || s(32) != 1.
            || s(36) != 1.
            || inset != s(52)
            || cpu.v[17] as u64 != u64::from(offset.to_bits()) * 0x100000001
        {
            return None;
        }
        Some(Self {
            extent: [x, y],
            inset,
            offset,
            scale,
            radius: s(4),
            weights: [s(60), s(84)],
            step: s(96),
        })
    }

    fn pixel(&self, x: f32, y: f32, table: &[f32; 64]) -> Option<u32> {
        // A zero radial vector would give a NaN even with zero radial mix.
        // Keep those pixels on ARM, along with extreme coordinates.
        let radial_y = (self.extent[0] * y) * self.radius;
        if !(x.abs() <= 4096. && y.abs() <= 4096. && (x.abs() >= 0.001 || radial_y.abs() >= 0.001)) {
            return None;
        }
        let dx = x.abs() - self.extent[0];
        let dy = y.abs() - self.extent[1];
        let u = self.inset + dx;
        let v = self.inset + dy;
        let a = ((self.offset + dx) * self.scale).max(0.);
        let b = ((self.offset + dy) * self.scale).max(0.);
        let r = if a.max(b) == 0. { 0. } else { a.min(b) / a.max(b) };
        let f = if a < b { r - 1. } else { 1. - r };
        let blend = (f + 0.5).clamp(0., 1.);
        let norm = (a * a + b * b).sqrt();
        let c = f32::from_bits;
        let poly = c(0x3f6d11e0)
            .mul_add(r, c(0xc049fc11))
            .mul_add(r, c(0x406909c0))
            .mul_add(r, c(0xbfa24ecf))
            .mul_add(r, c(0xbe897ce5));
        let denom = (r * r * norm.min(1.)).mul_add(poly, 1.);
        if !(0.125..=8.).contains(&denom) {
            return None;
        }
        let mut distance = (norm + 1.) + (-1. / denom);
        let [w0, w1] = self.weights;
        if w0 != 0. || w1 != 0. {
            let adjust = |z: f32| c(0x3fc3ab4b).mul_add(z, c(0xbf075697)).max(0.);
            let (a, b) = (adjust(a), adjust(b));
            let curve = (a * a + b * b).sqrt().mul_add(c(0x3f277765), c(0x3eb11136) - distance);
            let t = curve * w0;
            distance = curve.mul_add(w1, -t).mul_add(blend, (distance - 1.) + t);
        } else {
            distance -= 1.;
        }
        if distance.abs() > 65000. {
            return None;
        }
        let d = self.offset * half(distance);
        if d.abs() > 65000. {
            return None;
        }
        let d = half(half(u.max(v).min(0.)) + half(d));
        if d.abs() > 510. {
            return None;
        }
        let depth = half(d * 127.).clamp(-32768., 32767.) as i16;
        let (p, q) = (u.max(0.), v.max(0.));
        let sq = p * p + q * q;
        let (nx, ny) = if p == 0. && q == 0. {
            if u > v { (1., 0.) } else { (0., 1.) }
        } else {
            let k = inverse_length(sq)?;
            (half(p * k), half(q * k))
        };
        let sq = half(half(nx * nx) + half(ny * ny));
        let idx = (sq.to_bits() >> 13).wrapping_sub(0x1c000 + 0x3be0);
        let inv = *table.get(idx as usize)?;
        let pack = |v: f32, coord: f32| {
            let val = half(half(v * inv) * 127.);
            let signed = if coord < 0. { -val } else { val };
            signed.clamp(-128., 127.) as i8 as u8 as u32
        };
        Some(depth as u16 as u32 | pack(nx, x) << 16 | pack(ny, y) << 24)
    }
}
pub struct Raster {
    table: [f32; 64],
}
impl Default for Raster {
    fn default() -> Self {
        Self { table: normalization() }
    }
}
impl Raster {
    pub fn draw(&self, shape: &Shape, mut x: f32, y: f32, out: &mut [u8]) -> Option<f32> {
        for pixel in out.chunks_exact_mut(4) {
            pixel.copy_from_slice(&shape.pixel(x, y, &self.table)?.to_le_bytes());
            x += shape.step;
        }
        Some(x)
    }
}

struct CachedSpan {
    shape: Shape,
    origin: u64,
    end: f32,
    result: Vec<u8>,
}
#[derive(Default)]
pub struct Cache {
    raster: Raster,
    rows: Vec<Option<CachedSpan>>,
}
impl Cache {
    pub fn render(&mut self, shape: Shape, origin: u64, out: &mut [u8]) -> Option<(u64, bool)> {
        if self.rows.is_empty() {
            self.rows.resize_with(4096, || None);
        }
        let hash = origin.wrapping_mul(0x9e3779b97f4a7c15)
            ^ (u64::from(shape.step.to_bits()).wrapping_mul(0xd6e8feb86659fd93));
        let slot = &mut self.rows[(hash >> 52) as usize];
        let y = f32::from_bits((origin >> 32) as u32);
        let point = |x: f32| u64::from(x.to_bits()) | (u64::from((y + 0.).to_bits()) << 32);
        if let Some(hit) = slot
            && hit.origin == origin
            && hit.shape == shape
            && hit.result.len() == out.len()
        {
            out.copy_from_slice(&hit.result);
            return Some((point(hit.end), true));
        }
        let end = self.raster.draw(&shape, f32::from_bits(origin as u32), y, out)?;
        let mut result = slot.take().map(|old| old.result).unwrap_or_default();
        result.clear();
        result.extend_from_slice(out);
        *slot = Some(CachedSpan { shape, origin, end, result });
        Some((point(end), false))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use fp::{Ctx, H, Rounding::TieEven, S};

    fn geometry(weights: [f32; 2], inset: f32) -> Shape {
        Shape {
            extent: [32., 32.],
            offset: 16.,
            inset,
            scale: 1. / 16.,
            radius: 1. / 32.,
            weights,
            step: 0.25,
        }
    }
    fn origin(x: f32, y: f32) -> u64 {
        u64::from(x.to_bits()) | u64::from(y.to_bits()) << 32
    }

    #[test]
    fn matches_arm_distance_and_normals() {
        // FNV-1a of all four bytes per pixel from the original ARM64
        // loop on synthetic spans, including the weight-dependent branch.
        let mut cache = Cache::default();
        for (shape, want) in [
            (geometry([0., 0.], 16.), 0xef30a559d45d9034u64),
            (geometry([1., 1.], 7.), 0x30b306d657fe3c96),
            (geometry([0.5, 1.], 10.), 0xf86f95e1594a8157),
        ] {
            for hit in [false, true] {
                let mut out = [0; 1024];
                let end = cache.render(shape, origin(-31.25, 28.125), &mut out);
                assert_eq!(end, Some((origin(32.75, 28.125), hit)));
                let digest = out
                    .iter()
                    .fold(0xcbf29ce484222325u64, |h, &v| (h ^ u64::from(v)).wrapping_mul(0x100000001b3));
                assert_eq!(digest, want);
            }
        }
    }

    #[test]
    fn rejected_rows_do_not_replace_a_verified_result() {
        let mut cache = Cache::default();
        let mut pixels = [0; 256];
        let shape = geometry([0., 0.], 16.);
        let xy = origin(-1., 1.);
        assert_eq!(cache.render(shape, xy, &mut pixels), Some((origin(15., 1.), false)));
        let good = pixels;
        assert!(cache.render(shape, origin(-1., 0.), &mut pixels).is_none());
        assert!(cache.render(shape, origin(f32::NAN, 0.), &mut pixels).is_none());
        assert!(cache.render(shape, origin(1024., 32.), &mut pixels).is_none());
        assert_eq!(cache.render(shape, xy, &mut pixels), Some((origin(15., 1.), true)));
        assert_eq!(pixels, good);
        assert_eq!(cache.render(shape, xy, &mut pixels[..128]), Some((origin(7., 1.), false)));
    }

    #[test]
    fn half_boundaries_follow_arm_rounding() {
        let mut ctx = Ctx::new(0);
        let wide = |x| f32::from_bits(fp::convert(H, S, x, TieEven, &mut Ctx::new(0)) as u32);
        for h in 0..0x7bff {
            let midpoint = (wide(h) + wide(h + 1)) * 0.5;
            for x in [midpoint.next_down(), midpoint, midpoint.next_up()] {
                let want = wide(fp::convert(S, H, x.to_bits().into(), TieEven, &mut ctx));
                assert_eq!(half(x).to_bits(), want.to_bits());
                assert_eq!(half(-x).to_bits(), (-want).to_bits());
            }
        }
    }

    #[test]
    fn gradient_normalization_matches_arm_estimate_and_steps() {
        let mut seed = 0x9b1491u32;
        for _ in 0..10000 {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            let x = f32::from_bits((seed & 0x7fffff) | ((64 + (seed >> 24) % 110) << 23));
            let input = u64::from(x.to_bits());
            let mut ctx = Ctx::new(0);
            let mut y = fp::rsqrt_estimate(S, input, &mut ctx);
            for _ in 0..2 {
                let sq = fp::mul(S, y, y, &mut ctx);
                let f = fp::step_fused(S, input, sq, true, &mut ctx);
                y = fp::mul(S, y, f, &mut ctx);
            }
            assert_eq!(inverse_length(x).unwrap().to_bits(), y as u32);
        }
    }
}
