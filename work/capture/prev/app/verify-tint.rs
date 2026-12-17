// Independent guest FP reference for the Wasm cache and WebGPU pixel paths.
#![allow(dead_code)]
#[path = "../Vetro/crates/vetro-cpu/src/bits.rs"]
mod bits;
#[path = "../Vetro/crates/vetro-cpu/src/simd/fp.rs"]
mod fp;
#[path = "../Vetro/crates/vetro-machine/src/tint.rs"]
mod tint;
use fp::S;
use std::io::Write;

fn reference(p: u32, m: &[f32; 20]) -> u32 {
    if p >> 24 == 0 {
        return 0;
    }
    let mut ctx = fp::Ctx::new(0);
    let enc = |f: f32| u64::from(f.to_bits());
    let channel = |shift: u32| enc(((p >> shift) & 255) as f32);
    let a = channel(24);
    let inv = fp::div(S, enc(1.), a, &mut ctx);
    let x = [
        fp::mul(S, channel(16), inv, &mut ctx),
        fp::mul(S, channel(8), inv, &mut ctx),
        fp::mul(S, channel(0), inv, &mut ctx),
        fp::mul(S, a, 0x3b808081, &mut ctx),
    ];
    let mut q = [0u64; 4];
    for c in 0..4 {
        q[c] = enc(m[16 + c]);
        for i in 0..4 {
            q[c] = fp::mul_add(S, q[c], enc(m[4 * i + c]), x[i], &mut ctx);
        }
    }
    let mut pixel = 0;
    for (c, shift) in [16, 8, 0, 24].into_iter().enumerate() {
        let v = if c == 3 {
            q[3]
        } else {
            fp::mul(S, q[c], q[3], &mut ctx)
        };
        let clamped = f32::from_bits(v as u32).clamp(0., 1.);
        let packed = fp::mul_add(S, enc(0.5), enc(clamped), enc(255.), &mut ctx);
        pixel |= (f32::from_bits(packed as u32) as u32) << shift;
    }
    assert_eq!(ctx.flags & !0x18, 0);
    pixel
}

fn bytes(m: &[f32; 20]) -> [u8; 80] {
    std::array::from_fn(|i| m[i / 4].to_le_bytes()[i % 4])
}

fn main() {
    let mut cache = tint::Tint::default();
    for invalid in [f32::NAN, f32::INFINITY, 2.1, -2.1, 1.] {
        assert!(!cache.select(&bytes(&[invalid; 20])));
    }
    let mut seed = 0x5d1a42u32;
    let mut random = || {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        seed
    };
    let mut out = std::io::stdout().lock();
    for (case, n) in [1u32, 127, 128, 129, 223, 256, 4095]
        .into_iter()
        .chain([4096; 32])
        .enumerate()
    {
        let m = std::array::from_fn(|i| match case {
            0 | 1 | 7 => {
                if i % 5 == 0 {
                    1.
                } else {
                    0.
                }
            }
            2 | 8 => {
                if i == 19 {
                    1.
                } else if i >= 16 {
                    0.5
                } else {
                    0.
                }
            }
            3 | 9 => {
                if i < 4 {
                    2.
                } else if i < 8 {
                    -2.
                } else {
                    0.
                }
            }
            4 | 10 => {
                if i >= 16 {
                    -1.25
                } else if i % 5 == 0 {
                    2.
                } else {
                    0.
                }
            }
            5 | 11 => {
                if i == 19 {
                    1.
                } else if i == 16 {
                    0.50000006
                } else {
                    f32::from_bits(1)
                }
            }
            6 | 12 => {
                if i >= 16 {
                    0.25
                } else if i < 4 {
                    -1.
                } else {
                    0.875
                }
            }
            _ => (random() as i32 as f32) * (0.799 / 2147483648.),
        });
        assert!(cache.select(&bytes(&m)));
        assert!(cache.select(&bytes(&m)));
        out.write_all(&n.to_le_bytes()).unwrap();
        for v in cache.fixed {
            out.write_all(&v.to_le_bytes()).unwrap();
        }
        let mut expected = Vec::new();
        for i in 0..n {
            let a = i % 256;
            let mut ch = || random() % (a + 1);
            let p = match i % 29 {
                0 => 0x00ffffff,
                1 => 0x01ffffff,
                2 => 0xff804020,
                3 => 0xffffffff,
                _ => a << 24 | ch() << 16 | ch() << 8 | ch(),
            };
            let want = reference(p, &m);
            assert_eq!(cache.pixel(p, None), want, "case {case}, pixel {p:x}");
            assert_eq!(cache.pixel(p, None), want);
            out.write_all(&p.to_le_bytes()).unwrap();
            expected.push(want);
        }
        for v in expected {
            out.write_all(&v.to_le_bytes()).unwrap();
        }
    }
}
