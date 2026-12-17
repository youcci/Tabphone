//! QuartzCore's BGRA8 span transform. The input is premultiplied and the
//! matrix has four RGBA columns followed by the bias. Preserve unbounded
//! alpha for the RGB product. Clamp only when packing the output bytes.
const SCALE: f32 = 2097152.0;

#[derive(Default)]
pub(crate) struct Tint {
    pub matrix: [f32; 20],
    pub fixed: [i32; 20],
    colors: Vec<(u32, u32)>,
    pub cooldown: usize,
}

impl Tint {
    pub fn select(&mut self, data: &[u8; 80]) -> bool {
        let m: [f32; 20] =
            std::array::from_fn(|i| f32::from_le_bytes(data[i * 4..i * 4 + 4].try_into().unwrap()));
        if !self.colors.is_empty() && m == self.matrix {
            return true;
        }
        // Bounds for the Q21 shader. Each product by a byte fits i32.
        if !m.iter().all(|x| x.abs() <= 2.0)
            || (0..4).any(|c| (0..5).map(|k| f64::from(m[k * 4 + c].abs())).sum::<f64>() > 4.0)
        {
            return false;
        }
        self.matrix = m;
        self.fixed = m.map(|x| (x * SCALE).round_ties_even() as i32);
        self.colors.clear();
        // Transparent black maps to itself for every matrix.
        self.colors.resize(4096, (0, 0));
        true
    }

    pub fn pixel(&mut self, source: u32, gpu: Option<u32>) -> u32 {
        if source >> 24 == 0 {
            return 0;
        }
        let index = (source.wrapping_mul(0x9e3779b1) >> 20) as usize;
        let slot = &mut self.colors[index];
        if slot.0 != source {
            let color = gpu.unwrap_or_else(|| transform(source, &self.matrix));
            *slot = (source, color);
        }
        slot.1
    }
}

fn transform(p: u32, m: &[f32; 20]) -> u32 {
    let a = (p >> 24) as f32;
    let inv = 1.0 / a;
    let x = [
        ((p >> 16) & 255) as f32 * inv,
        ((p >> 8) & 255) as f32 * inv,
        (p & 255) as f32 * inv,
        a * f32::from_bits(0x3b808081),
    ];
    let dot = |k: usize| {
        let mut v = m[16 + k];
        for i in 0..4 {
            v = m[i * 4 + k].mul_add(x[i], v);
        }
        v
    };
    let alpha = dot(3);
    let pack = |v: f32| v.clamp(0.0, 1.0).mul_add(255.0, 0.5) as u32;
    pack(alpha) << 24 | pack(dot(0) * alpha) << 16 | pack(dot(1) * alpha) << 8 | pack(dot(2) * alpha)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changing_coefficients_invalidates_colors() {
        let mut t = Tint::default();
        let data = |m: [f32; 20]| std::array::from_fn(|i| m[i / 4].to_le_bytes()[i % 4]);
        let mut m = [0.; 20];
        for i in [0, 5, 10, 15] {
            m[i] = 1.;
        }
        assert!(t.select(&data(m)));
        assert_eq!(t.fixed[0], SCALE as i32);
        assert_eq!(t.pixel(0x80402010, None), 0x80402010);
        assert_eq!(t.pixel(0xffffff, None), 0);
        // Keep the readback budget independent of matrix changes.
        t.cooldown = 512;
        m[0] = 0.;
        assert!(t.select(&data(m)));
        assert_eq!(t.cooldown, 512);
        assert_eq!(t.pixel(0x80402010, None), 0x80002010);
        for bad in [f32::NAN, f32::INFINITY, 2.1, -2.1, 1.] {
            assert!(!t.select(&data([bad; 20])));
        }
        assert!(t.select(&data(m)));
        assert_eq!(t.pixel(0x80402010, None), 0x80002010);
    }

    #[test]
    fn clamping_follows_alpha_multiply() {
        let mut t = Tint::default();
        let mut m = [0.; 20];
        m[16] = 0.5f32;
        m[17] = 0.25;
        m[18] = -0.5;
        m[19] = 2.;
        assert!(t.select(&std::array::from_fn(|i| m[i / 4].to_le_bytes()[i % 4])));
        assert_eq!(t.pixel(0xff000000, None), 0xffff8000);
        assert_eq!(t.pixel(0, None), 0);
    }
}
