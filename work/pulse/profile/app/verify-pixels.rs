// Test-only entry points for the isolated Wasm routines in check-pixels.mjs.
// The JS caller allocates the input and output buffers in newly grown memory.
#![no_std]
use core::arch::wasm32::*;
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    unreachable()
}
include!("pixels.rs");

#[unsafe(no_mangle)]
pub unsafe extern "C" fn verify(ptr: *mut u8, n: usize, w: usize) -> u32 {
    let a = unsafe { core::slice::from_raw_parts_mut(ptr, n * 8) };
    if w == 0 {
        expand_half(a, n);
        return 0;
    }
    let (f, b) = a.split_at_mut(n * 4);
    simd(f, b, w) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn rows() -> u32 {
    let mut counts = [0usize, 0];
    let mut cases = 0;
    for bpp in [1, 4, 8] {
        for sx in [
            -3 * 65536,
            -65536,
            -35671,
            -2729,
            0,
            1,
            41117,
            65536,
            3 * 65536,
        ] {
            for sy in [
                -2 * 65536,
                -65536,
                -47771,
                -2501,
                -1,
                1,
                2577,
                58437,
                65536,
                3 * 65536,
            ] {
                for n in [1usize, 2, 7, 64, 256, 1024, 4096] {
                    for clamp in [true, false] {
                        let step = |ds: i32| {
                            if clamp {
                                Axis::new(0x003abbcd, ds as u32, 0x027affff, true, n)
                            } else {
                                Axis::new(0x3800bbcd, ds as u32, 0x7ffeffff, false, n)
                            }
                        };
                        let (x, y) = (step(sx).unwrap(), step(sy).unwrap());
                        let mut lines = [RowWindow::default(); 2];
                        let (a, b) = (x.at(0), x.at(n - 1));
                        let left = a.0.min(b.0);
                        let end = a.1.max(b.1) + 1;
                        let mut run = (2 + 2 * x.step.abs() / y.step.abs()).min(8);
                        if x.step < 0 {
                            run = -run;
                        }
                        for i in 0..n {
                            let (l, r, _) = x.at(i);
                            let (t, b, _) = y.at(i);
                            for row in [t, b] {
                                let load = |addr: usize| {
                                    ((row * 90379 + addr * 16901 + addr / 37) % 251) as u8
                                };
                                let texels = lines[row & 1]
                                    .texels(row, l, r, bpp, (left, end), run, |offset, buf| {
                                        assert!(
                                            offset >= left * bpp && offset + buf.len() <= end * bpp
                                        );
                                        counts[0] += 1;
                                        for (k, v) in buf.iter_mut().enumerate() {
                                            *v = load(k + offset);
                                        }
                                        Some(())
                                    })
                                    .unwrap();
                                assert_eq!(texels.len(), (r + 1 - l) * bpp);
                                for (i, &v) in texels.iter().enumerate() {
                                    assert_eq!(v, load(l * bpp + i));
                                }
                                counts[1] += 1;
                            }
                        }
                        cases += 1;
                    }
                }
            }
        }
    }
    assert_eq!(cases, 3780);
    assert_eq!(counts[1], 5886000);
    counts[0] as u32
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn resample(ptr: *mut u8, n: usize) {
    sample_local(unsafe { core::slice::from_raw_parts_mut(ptr, n * 20) });
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn pack(ptr: *mut u8, n: usize) -> u32 {
    let a = unsafe { core::slice::from_raw_parts_mut(ptr, n * 4) };
    let Some(inexact) = validate_f32(a) else {
        return 2;
    };
    pack_local(a);
    inexact as u32
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn resample_half(ptr: *mut u8, n: usize) {
    sample_half_local(unsafe { core::slice::from_raw_parts_mut(ptr, n * 36) });
}

mod composite;

#[unsafe(no_mangle)]
pub unsafe extern "C" fn colors(ptr: *mut u8, n: usize, color: u32, masked: bool) {
    // The test caller supplies three adjacent pixel spans in newly grown RAM.
    let bytes = unsafe { core::slice::from_raw_parts_mut(ptr, n * 12) };
    let (row, inputs) = bytes.split_at_mut(4 * n);
    if masked {
        let (other, mask) = inputs.split_at(4 * n);
        composite::mix(row, other, mask);
    } else {
        composite::modulate(row, color);
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn luma(ptr: *mut u32) {
    // The test supplies two full rows and space for the fallback table.
    let n = composite::LUMA_ENTRIES;
    let bytes = unsafe { core::slice::from_raw_parts_mut(ptr, n * 3) };
    let (row, rest) = bytes.split_at_mut(n);
    let (src, table) = rest.split_at_mut(n);
    for (i, w) in table.iter_mut().enumerate() {
        *w = composite::luma_weights(i as u32);
    }
    for (p, &q) in row.iter_mut().zip(src.iter()) {
        *p = composite::luma_pixel(*p, q, table).0;
    }
}
