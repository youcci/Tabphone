// Build an independent reference using the guest CPU's actual FP model.
#![allow(dead_code)]
#[path = "../Vetro/crates/vetro-cpu/src/bits.rs"]
mod bits;
#[path = "../Vetro/crates/vetro-cpu/src/simd/fp.rs"]
mod fp;
use std::io::Write;

fn main() {
    let mut random = 1837502u32;
    let mut half = || {
        random ^= random << 13;
        random ^= random >> 17;
        random ^= random << 5;
        let h = random as u16;
        if h & 0x7c00 == 0x7c00 { h ^ 0x0400 } else { h }
    };
    let mut out = std::io::stdout().lock();
    for (case, n) in [
        1, 127, 128, 129, 484, 1600, 5120, 16384, 16384, 16384, 16384,
    ]
    .into_iter()
    .enumerate()
    {
        let mut matrix = [0u16; 20];
        for (i, c) in matrix.iter_mut().enumerate() {
            *c = match case {
                0 => 0x8000,
                1 => {
                    if i % 5 == 0 {
                        0x3c00
                    } else {
                        0
                    }
                }
                2 => {
                    if i < 16 {
                        0x7bff
                    } else {
                        0
                    }
                }
                3 => {
                    if i >= 16 {
                        0x8001
                    } else {
                        0x3800
                    }
                }
                4 => {
                    if i >= 16 {
                        0x3c00
                    } else {
                        0x1000
                    }
                }
                5 | 6 | 7 => half() & 0xbbff,
                _ => half(),
            }
        }
        let mut src = vec![];
        let mut dst = vec![];
        let mut flags = vec![];
        for i in 0..n {
            let pixel: [u16; 4] = std::array::from_fn(|j| match case {
                0 => 0,
                2 => 0x4000,
                3 => [1, 2, 0x8001, i as u16][j],
                4 => [0x3c00, 0x0010, 0x8001, 0x8000][j],
                7 => {
                    let h = (4 * i + j) as u16;
                    if h & 0x7c00 == 0x7c00 { 0 } else { h }
                }
                _ => half(),
            });
            src.extend(pixel);
            let mut ctx = fp::Ctx::new(0);
            let mut retry = false;
            for j in 0..4 {
                let mut v = matrix[16 + j] as u64;
                for k in 0..4 {
                    v = fp::mul_add(
                        fp::H,
                        v,
                        matrix[k * 4 + j] as u64,
                        pixel[k] as u64,
                        &mut ctx,
                    );
                    retry |= v & 0x7c00 == 0x7c00;
                }
                dst.push(v as u16);
            }
            flags.push(if retry { 0x8000u32 } else { ctx.flags });
        }
        out.write_all(&(n as u32).to_le_bytes()).unwrap();
        for v in matrix.into_iter().chain(src).chain(dst) {
            out.write_all(&v.to_le_bytes()).unwrap();
        }
        for f in flags {
            out.write_all(&f.to_le_bytes()).unwrap();
        }
    }
}
