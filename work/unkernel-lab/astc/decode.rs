// SPDX-License-Identifier: AGPL-3.0-only
// One isolated decoder instance per guest renderer. Caller copies the
// untrusted blocks in, then copies the result out before the next request.
use astc_decode::{Footprint, astc_decode_block};
use std::sync::Mutex;

static INPUT: Mutex<Vec<u8>> = Mutex::new(Vec::new());
static OUTPUT: Mutex<Vec<u8>> = Mutex::new(Vec::new());

#[unsafe(no_mangle)]
pub extern "C" fn reserve(n: usize) -> *mut u8 {
    if n == 0 || n > 32 << 20 {
        return std::ptr::null_mut();
    }
    let mut input = INPUT.lock().unwrap();
    input.resize(n, 0);
    input.as_mut_ptr()
}

fn expand(input: &[u8], w: usize, h: usize, pitch: usize, edge: usize, dst: &mut Vec<u8>) -> bool {
    if !(1..=4096).contains(&w) || !(1..=4096).contains(&h) {
        return false;
    }
    let footprint = match edge {
        4 => Footprint::ASTC_4X4,
        8 => Footprint::ASTC_8X8,
        _ => return false,
    };
    let row = w.div_ceil(edge) * 16;
    let rows = h.div_ceil(edge);
    if pitch < row
        || pitch % 16 != 0
        || pitch.checked_mul(rows - 1).and_then(|n| n.checked_add(row)) != Some(input.len())
    {
        return false;
    }
    let stride = (w * 4).next_multiple_of(256);
    dst.resize(stride * h, 0);
    let mut prior = None;
    let mut tile = [0u8; 256];
    for y in 0..rows {
        for x in 0..w.div_ceil(edge) {
            let at = y * pitch + x * 16;
            let block: &[u8; 16] = input[at..at + 16].try_into().unwrap();
            if prior != Some(block) {
                if !astc_decode_block(block, footprint, |i, j, color| {
                    let p = (i as usize + edge * j as usize) * 4;
                    tile[p..p + 4].copy_from_slice(&color);
                }) {
                    return false;
                }
                prior = Some(block);
            }
            let n = 4 * (w - x * edge).min(edge);
            for j in 0..(h - edge * y).min(edge) {
                let p = (edge * y + j) * stride + x * edge * 4;
                let tile_start = j * edge * 4;
                dst[p..p + n].copy_from_slice(&tile[tile_start..tile_start + n]);
            }
        }
    }
    true
}

#[unsafe(no_mangle)]
pub extern "C" fn decode(w: usize, h: usize, pitch: usize, edge: usize) -> *const u8 {
    let mut output = OUTPUT.lock().unwrap();
    if expand(&INPUT.lock().unwrap(), w, h, pitch, edge, &mut output) {
        output.as_ptr()
    } else {
        std::ptr::null()
    }
}

#[test]
fn cropped_rows_and_padding() {
    let mut input = [0u8; 80];
    for offset in [0, 16, 48, 64] {
        input[offset..offset + 8].copy_from_slice(&[252, 253, 255, 255, 255, 255, 255, 255]);
        input[offset + 9] = offset as u8;
        input[offset + 15] = 255;
    }
    let mut out = vec![];
    assert!(expand(&input, 6, 5, 48, 4, &mut out));
    assert_eq!(out.len(), 5 * 256);
    assert_eq!(&out[3 * 256 + 20..3 * 256 + 24], &[16, 0, 0, 255]);
    assert_eq!(&out[4 * 256 + 20..4 * 256 + 24], &[64, 0, 0, 255]);
    assert!(expand(&input, 10, 9, 48, 8, &mut out));
    assert_eq!(&out[7 * 256 + 36..7 * 256 + 40], &[16, 0, 0, 255]);
    assert_eq!(&out[8 * 256 + 36..8 * 256 + 40], &[64, 0, 0, 255]);
    assert!(!expand(&input, 10, 9, 48, 0, &mut out));
    assert!(!expand(&input[..79], 6, 5, 48, 4, &mut out));
    assert!(!expand(&input, 6, 5, 16, 4, &mut out));
    assert!(!expand(&input, 0, 5, 48, 4, &mut out));
    assert!(!expand(&[0; 16], 4, 4, 16, 4, &mut out));
}
