// SPDX-License-Identifier: AGPL-3.0-only
// Portable WebAssembly SIMD128 standard LZ4 block compressor/decompressor,
// zero-page detector, and 64-bit chunk hasher for Tabphone v7 checkpoints.

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
use core::arch::wasm32::*;
use std::cell::UnsafeCell;

const HASH_LOG: u32 = 14;
const HASH_SIZE: usize = 1 << HASH_LOG;
const HASH_SHIFT: u32 = 32 - HASH_LOG;
const SMALL_HASH_LOG: u32 = 12;
const SMALL_HASH_SIZE: usize = 1 << SMALL_HASH_LOG;
const SMALL_HASH_SHIFT: u32 = 32 - SMALL_HASH_LOG;
const MIN_MATCH: usize = 4;
const MF_LIMIT: usize = 12;
const LAST_LITERALS: usize = 5;
const MAX_DISTANCE: usize = 65535;
const MAX_SCRATCH: usize = 40 * 1024 * 1024;

struct State {
    scratch: Vec<u8>,
    small_table: [u16; SMALL_HASH_SIZE],
    hash_table: [i32; HASH_SIZE],
    hash_out: [u32; 2],
}

// Single-threaded per Web Worker instance.
struct Cell(UnsafeCell<Option<State>>);
unsafe impl Sync for Cell {}

static STATE: Cell = Cell(UnsafeCell::new(None));

#[inline(always)]
fn with_state<R>(f: impl FnOnce(&mut State) -> R) -> R {
    let slot = unsafe { &mut *STATE.0.get() };
    let st = slot.get_or_insert_with(|| State {
        scratch: Vec::new(),
        small_table: [0; SMALL_HASH_SIZE],
        hash_table: [-1; HASH_SIZE],
        hash_out: [0, 0],
    });
    f(st)
}

#[inline(always)]
pub fn is_zero_slice(data: &[u8]) -> bool {
    let len = data.len();
    let ptr = data.as_ptr();
    let mut i = 0usize;

    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    unsafe {
        while i + 64 <= len {
            let a = v128_load(ptr.add(i) as *const v128);
            let b = v128_load(ptr.add(i + 16) as *const v128);
            let c = v128_load(ptr.add(i + 32) as *const v128);
            let d = v128_load(ptr.add(i + 48) as *const v128);
            if v128_any_true(v128_or(v128_or(a, b), v128_or(c, d))) {
                return false;
            }
            i += 64;
        }
        while i + 16 <= len {
            if v128_any_true(v128_load(ptr.add(i) as *const v128)) {
                return false;
            }
            i += 16;
        }
    }

    while i + 8 <= len {
        let w = unsafe { core::ptr::read_unaligned(ptr.add(i) as *const u64) };
        if w != 0 {
            return false;
        }
        i += 8;
    }
    while i < len {
        if data[i] != 0 {
            return false;
        }
        i += 1;
    }
    true
}

/// Exact bit-for-bit match of JS `hashChunk64` in `lz4.mjs` so base+delta
/// checkpoints are 100% interchangeable between JS and Wasm implementations.
#[inline(always)]
pub fn hash_chunk_64_slice(data: &[u8]) -> [u32; 2] {
    let words = data.len() >> 2;
    let ptr = data.as_ptr() as *const u32;
    let mut h1: u32 = 0x811c9dc5;
    let mut h2: u32 = 0x9e3779b1;
    let mut i = 0usize;
    while i + 4 <= words {
        let w0 = unsafe { core::ptr::read_unaligned(ptr.add(i)) }.to_le();
        h1 = (h1 ^ w0).wrapping_mul(0x01000193);
        h2 = (h2 ^ (w0 >> 11) ^ w0).wrapping_mul(0x85ebca6b);
        let w1 = unsafe { core::ptr::read_unaligned(ptr.add(i + 1)) }.to_le();
        h1 = (h1 ^ w1).wrapping_mul(0x01000193);
        h2 = (h2 ^ (w1 >> 11) ^ w1).wrapping_mul(0x85ebca6b);
        let w2 = unsafe { core::ptr::read_unaligned(ptr.add(i + 2)) }.to_le();
        h1 = (h1 ^ w2).wrapping_mul(0x01000193);
        h2 = (h2 ^ (w2 >> 11) ^ w2).wrapping_mul(0x85ebca6b);
        let w3 = unsafe { core::ptr::read_unaligned(ptr.add(i + 3)) }.to_le();
        h1 = (h1 ^ w3).wrapping_mul(0x01000193);
        h2 = (h2 ^ (w3 >> 11) ^ w3).wrapping_mul(0x85ebca6b);
        i += 4;
    }
    while i < words {
        let w = unsafe { core::ptr::read_unaligned(ptr.add(i)) }.to_le();
        h1 = (h1 ^ w).wrapping_mul(0x01000193);
        h2 = (h2 ^ (w >> 11) ^ w).wrapping_mul(0x85ebca6b);
        i += 1;
    }
    h1 ^= h1 >> 16;
    h2 ^= h2 >> 16;
    if (h1 | h2) == 0 {
        h1 = 1;
    }
    [h1, h2]
}

#[inline(always)]
unsafe fn read_u32_le(ptr: *const u8) -> u32 {
    unsafe { core::ptr::read_unaligned(ptr as *const u32) }.to_le()
}

#[inline(always)]
unsafe fn fast_copy(src: *const u8, dst: *mut u8, len: usize) {
    if len <= 16 {
        let mut i = 0usize;
        if len >= 8 {
            unsafe {
                let v0 = core::ptr::read_unaligned(src as *const u64);
                core::ptr::write_unaligned(dst as *mut u64, v0);
                let v1 = core::ptr::read_unaligned(src.add(len - 8) as *const u64);
                core::ptr::write_unaligned(dst.add(len - 8) as *mut u64, v1);
            }
            return;
        }
        if len >= 4 {
            unsafe {
                let v0 = core::ptr::read_unaligned(src as *const u32);
                core::ptr::write_unaligned(dst as *mut u32, v0);
                let v1 = core::ptr::read_unaligned(src.add(len - 4) as *const u32);
                core::ptr::write_unaligned(dst.add(len - 4) as *mut u32, v1);
            }
            return;
        }
        while i < len {
            unsafe { *dst.add(i) = *src.add(i) };
            i += 1;
        }
        return;
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    if len <= 64 {
        let mut i = 0usize;
        while i + 16 <= len {
            unsafe {
                let v = v128_load(src.add(i) as *const v128);
                v128_store(dst.add(i) as *mut v128, v);
            }
            i += 16;
        }
        if i < len {
            unsafe {
                let v = v128_load(src.add(len - 16) as *const v128);
                v128_store(dst.add(len - 16) as *mut v128, v);
            }
        }
        return;
    }
    unsafe { core::ptr::copy_nonoverlapping(src, dst, len) };
}

#[inline(always)]
unsafe fn count_match(src: *const u8, mut m: usize, mut r: usize, limit: usize) -> usize {
    let start = m;
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    while m + 16 <= limit {
        let va = unsafe { v128_load(src.add(m) as *const v128) };
        let vb = unsafe { v128_load(src.add(r) as *const v128) };
        let mask = i8x16_bitmask(i8x16_eq(va, vb)) as u32;
        if mask != 0xffff {
            return (m - start) + ((!mask) & 0xffff).trailing_zeros() as usize;
        }
        m += 16;
        r += 16;
    }
    while m + 8 <= limit {
        let a = unsafe { core::ptr::read_unaligned(src.add(m) as *const u64) }.to_le();
        let b = unsafe { core::ptr::read_unaligned(src.add(r) as *const u64) }.to_le();
        let diff = a ^ b;
        if diff != 0 {
            return (m - start) + (diff.trailing_zeros() >> 3) as usize;
        }
        m += 8;
        r += 8;
    }
    while m < limit && unsafe { *src.add(m) == *src.add(r) } {
        m += 1;
        r += 1;
    }
    m - start
}

/// Fast L1-resident LZ4 block compressor for chunks <= 64 KiB using a 4096-entry u16 table (8 KiB).
pub fn lz4_compress_small(
    src: &[u8],
    dst: &mut [u8],
    table: &mut [u16; SMALL_HASH_SIZE],
    max_out: usize,
) -> Option<usize> {
    let src_len = src.len();
    if src_len == 0 {
        return Some(0);
    }
    let bound = src_len + (src_len / 255) + 16;
    let limit = if max_out > 0 { max_out.min(dst.len()) } else { bound.min(dst.len()) };

    // 8 KiB zero fill (L1 cache resident) — store (pos + 1) so 0 means empty!
    unsafe { core::ptr::write_bytes(table.as_mut_ptr(), 0, SMALL_HASH_SIZE) };

    let sp = src.as_ptr();
    let dp = dst.as_mut_ptr();
    let mut s = 0usize;
    let mut anchor = 0usize;
    let mut d = 0usize;

    if src_len >= MF_LIMIT + 1 {
        let mflimit = src_len - MF_LIMIT;
        let match_limit = src_len - LAST_LITERALS;

        while s <= mflimit {
            let mut mp = 0usize;
            let mut found = false;
            let mut search_match_nb = 1usize << 6;

            while s <= mflimit {
                let v = unsafe { read_u32_le(sp.add(s)) };
                let h = (v.wrapping_mul(2654435761u32) >> SMALL_HASH_SHIFT) as usize;
                let prev = unsafe { *table.get_unchecked(h) } as usize;
                unsafe { *table.get_unchecked_mut(h) = (s + 1) as u16 };
                if prev != 0 {
                    let r = prev - 1;
                    if unsafe { read_u32_le(sp.add(r)) } == v {
                        mp = r;
                        found = true;
                        break;
                    }
                }
                s += search_match_nb >> 6;
                search_match_nb += 1;
            }

            if !found {
                break;
            }
            while s > anchor && mp > 0 && unsafe { *sp.add(s - 1) == *sp.add(mp - 1) } {
                s -= 1;
                mp -= 1;
            }

            let lit_len = s - anchor;
            let dist = s - mp;
            let match_len = unsafe { count_match(sp, s + MIN_MATCH, mp + MIN_MATCH, match_limit) };

            let needed = 1
                + if lit_len >= 15 { (lit_len - 15) / 255 + 1 } else { 0 }
                + lit_len
                + 2
                + if match_len >= 15 { (match_len - 15) / 255 + 1 } else { 0 };
            if d + needed > limit {
                return None;
            }

            let lit_tok = if lit_len < 15 { lit_len } else { 15 };
            let match_tok = if match_len < 15 { match_len } else { 15 };
            unsafe { *dp.add(d) = ((lit_tok << 4) | match_tok) as u8 };
            d += 1;

            if lit_len >= 15 {
                let mut rem = lit_len - 15;
                while rem >= 255 {
                    unsafe { *dp.add(d) = 255 };
                    d += 1;
                    rem -= 255;
                }
                unsafe { *dp.add(d) = rem as u8 };
                d += 1;
            }

            if lit_len > 0 {
                unsafe { fast_copy(sp.add(anchor), dp.add(d), lit_len) };
                d += lit_len;
            }

            unsafe {
                *dp.add(d) = (dist & 0xff) as u8;
                *dp.add(d + 1) = ((dist >> 8) & 0xff) as u8;
            }
            d += 2;

            if match_len >= 15 {
                let mut rem = match_len - 15;
                while rem >= 255 {
                    unsafe { *dp.add(d) = 255 };
                    d += 1;
                    rem -= 255;
                }
                unsafe { *dp.add(d) = rem as u8 };
                d += 1;
            }

            s += MIN_MATCH + match_len;
            anchor = s;
            if s <= mflimit {
                let p = s - 2;
                let v2 = unsafe { read_u32_le(sp.add(p)) };
                let h2 = (v2.wrapping_mul(2654435761u32) >> SMALL_HASH_SHIFT) as usize;
                unsafe { *table.get_unchecked_mut(h2) = (p + 1) as u16 };
            }
        }
    }

    let last_lit = src_len - anchor;
    let last_needed = 1 + if last_lit >= 15 { (last_lit - 15) / 255 + 1 } else { 0 } + last_lit;
    if d + last_needed > limit {
        return None;
    }

    if last_lit >= 15 {
        unsafe { *dp.add(d) = 0xf0 };
        d += 1;
        let mut rem = last_lit - 15;
        while rem >= 255 {
            unsafe { *dp.add(d) = 255 };
            d += 1;
            rem -= 255;
        }
        unsafe { *dp.add(d) = rem as u8 };
        d += 1;
    } else {
        unsafe { *dp.add(d) = (last_lit << 4) as u8 };
        d += 1;
    }
    if last_lit > 0 {
        unsafe { fast_copy(sp.add(anchor), dp.add(d), last_lit) };
        d += last_lit;
    }

    Some(d)
}

pub fn lz4_compress_slice(
    src: &[u8],
    dst: &mut [u8],
    table: &mut [i32; HASH_SIZE],
    max_out: usize,
) -> Option<usize> {
    let src_len = src.len();
    if src_len == 0 {
        return Some(0);
    }
    let bound = src_len + (src_len / 255) + 16;
    let limit = if max_out > 0 { max_out.min(dst.len()) } else { bound.min(dst.len()) };

    table.fill(-1);

    let sp = src.as_ptr();
    let dp = dst.as_mut_ptr();
    let mut s = 0usize;
    let mut anchor = 0usize;
    let mut d = 0usize;

    if src_len >= MF_LIMIT + 1 {
        let mflimit = src_len - MF_LIMIT;
        let match_limit = src_len - LAST_LITERALS;

        while s <= mflimit {
            let mut match_pos: isize = -1;
            let mut search_match_nb = 1usize << 6;

            while s <= mflimit {
                let v = unsafe { read_u32_le(sp.add(s)) };
                let h = (v.wrapping_mul(2654435761u32) >> HASH_SHIFT) as usize;
                let ref_pos = unsafe { *table.get_unchecked(h) };
                unsafe { *table.get_unchecked_mut(h) = s as i32 };
                if ref_pos >= 0 {
                    let r = ref_pos as usize;
                    if s - r <= MAX_DISTANCE && unsafe { read_u32_le(sp.add(r)) } == v {
                        match_pos = ref_pos as isize;
                        break;
                    }
                }
                s += search_match_nb >> 6;
                search_match_nb += 1;
            }

            if match_pos < 0 {
                break;
            }
            let mut mp = match_pos as usize;
            while s > anchor && mp > 0 && unsafe { *sp.add(s - 1) == *sp.add(mp - 1) } {
                s -= 1;
                mp -= 1;
            }

            let lit_len = s - anchor;
            let dist = s - mp;
            let match_len = unsafe { count_match(sp, s + MIN_MATCH, mp + MIN_MATCH, match_limit) };

            let needed = 1
                + if lit_len >= 15 { (lit_len - 15) / 255 + 1 } else { 0 }
                + lit_len
                + 2
                + if match_len >= 15 { (match_len - 15) / 255 + 1 } else { 0 };
            if d + needed > limit {
                return None;
            }

            let lit_tok = if lit_len < 15 { lit_len } else { 15 };
            let match_tok = if match_len < 15 { match_len } else { 15 };
            unsafe { *dp.add(d) = ((lit_tok << 4) | match_tok) as u8 };
            d += 1;

            if lit_len >= 15 {
                let mut rem = lit_len - 15;
                while rem >= 255 {
                    unsafe { *dp.add(d) = 255 };
                    d += 1;
                    rem -= 255;
                }
                unsafe { *dp.add(d) = rem as u8 };
                d += 1;
            }

            if lit_len > 0 {
                unsafe { fast_copy(sp.add(anchor), dp.add(d), lit_len) };
                d += lit_len;
            }

            unsafe {
                *dp.add(d) = (dist & 0xff) as u8;
                *dp.add(d + 1) = ((dist >> 8) & 0xff) as u8;
            }
            d += 2;

            if match_len >= 15 {
                let mut rem = match_len - 15;
                while rem >= 255 {
                    unsafe { *dp.add(d) = 255 };
                    d += 1;
                    rem -= 255;
                }
                unsafe { *dp.add(d) = rem as u8 };
                d += 1;
            }

            s += MIN_MATCH + match_len;
            anchor = s;
            if s <= mflimit {
                let p = s - 2;
                let v2 = unsafe { read_u32_le(sp.add(p)) };
                let h2 = (v2.wrapping_mul(2654435761u32) >> HASH_SHIFT) as usize;
                unsafe { *table.get_unchecked_mut(h2) = p as i32 };
            }
        }
    }

    let last_lit = src_len - anchor;
    let last_needed = 1 + if last_lit >= 15 { (last_lit - 15) / 255 + 1 } else { 0 } + last_lit;
    if d + last_needed > limit {
        return None;
    }

    if last_lit >= 15 {
        unsafe { *dp.add(d) = 0xf0 };
        d += 1;
        let mut rem = last_lit - 15;
        while rem >= 255 {
            unsafe { *dp.add(d) = 255 };
            d += 1;
            rem -= 255;
        }
        unsafe { *dp.add(d) = rem as u8 };
        d += 1;
    } else {
        unsafe { *dp.add(d) = (last_lit << 4) as u8 };
        d += 1;
    }
    if last_lit > 0 {
        unsafe { fast_copy(sp.add(anchor), dp.add(d), last_lit) };
        d += last_lit;
    }

    Some(d)
}

pub fn lz4_decompress_slice(src: &[u8], dst: &mut [u8]) -> Result<usize, i32> {
    let raw_len = dst.len();
    let src_len = src.len();
    if raw_len == 0 {
        return if src_len == 0 { Ok(0) } else { Err(-1) };
    }
    let sp = src.as_ptr();
    let dp = dst.as_mut_ptr();
    let mut s = 0usize;
    let mut d = 0usize;

    while s < src_len {
        let token = unsafe { *sp.add(s) };
        s += 1;

        let mut lit_len = (token >> 4) as usize;
        if lit_len == 15 {
            loop {
                if s >= src_len {
                    return Err(-2);
                }
                let b = unsafe { *sp.add(s) } as usize;
                s += 1;
                lit_len += b;
                if b != 255 {
                    break;
                }
            }
        }
        if s + lit_len > src_len || d + lit_len > raw_len {
            return Err(-3);
        }
        if lit_len > 0 {
            unsafe { fast_copy(sp.add(s), dp.add(d), lit_len) };
            s += lit_len;
            d += lit_len;
        }
        if s >= src_len {
            break;
        }

        if s + 2 > src_len {
            return Err(-4);
        }
        let dist = unsafe { (*sp.add(s) as usize) | ((*sp.add(s + 1) as usize) << 8) };
        s += 2;
        if dist == 0 || dist > d {
            return Err(-5);
        }

        let mut match_len = ((token & 0x0f) as usize) + MIN_MATCH;
        if (token & 0x0f) == 15 {
            loop {
                if s >= src_len {
                    return Err(-6);
                }
                let b = unsafe { *sp.add(s) } as usize;
                s += 1;
                match_len += b;
                if b != 255 {
                    break;
                }
            }
        }
        if d + match_len > raw_len {
            return Err(-7);
        }

        let mut ref_pos = d - dist;
        if dist >= match_len {
            unsafe { fast_copy(dp.add(ref_pos), dp.add(d), match_len) };
            d += match_len;
        } else if dist == 1 {
            let byte = unsafe { *dp.add(ref_pos) };
            unsafe { core::ptr::write_bytes(dp.add(d), byte, match_len) };
            d += match_len;
        } else if dist >= 8 {
            let mut rem = match_len;
            while rem >= dist {
                unsafe { fast_copy(dp.add(ref_pos), dp.add(d), dist) };
                d += dist;
                rem -= dist;
            }
            if rem > 0 {
                unsafe { fast_copy(dp.add(ref_pos), dp.add(d), rem) };
                d += rem;
            }
        } else {
            for _ in 0..match_len {
                unsafe { *dp.add(d) = *dp.add(ref_pos) };
                d += 1;
                ref_pos += 1;
            }
        }
    }

    if d != raw_len {
        return Err(-8);
    }
    Ok(d)
}

#[unsafe(no_mangle)]
pub extern "C" fn reserve(total_bytes: u32) -> u32 {
    let n = total_bytes as usize;
    if n > MAX_SCRATCH {
        return 0;
    }
    with_state(|st| {
        if st.scratch.len() < n {
            st.scratch.resize(n, 0);
        }
        st.scratch.as_mut_ptr() as u32
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn hash_out_ptr() -> u32 {
    with_state(|st| st.hash_out.as_mut_ptr() as u32)
}

#[unsafe(no_mangle)]
pub extern "C" fn is_zero_chunk(ptr: u32, len: u32) -> i32 {
    let slice = unsafe { core::slice::from_raw_parts(ptr as *const u8, len as usize) };
    if is_zero_slice(slice) { 1 } else { 0 }
}

#[unsafe(no_mangle)]
pub extern "C" fn hash_chunk_64(ptr: u32, len: u32) -> u32 {
    let slice = unsafe { core::slice::from_raw_parts(ptr as *const u8, len as usize) };
    let h = hash_chunk_64_slice(slice);
    with_state(|st| {
        st.hash_out = h;
        st.hash_out.as_ptr() as u32
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn lz4_compress(src_ptr: u32, src_len: u32, dst_ptr: u32, dst_cap: u32, max_out: u32) -> i32 {
    let src = unsafe { core::slice::from_raw_parts(src_ptr as *const u8, src_len as usize) };
    let dst = unsafe { core::slice::from_raw_parts_mut(dst_ptr as *mut u8, dst_cap as usize) };
    with_state(|st| {
        let res = if src.len() <= 65536 {
            lz4_compress_small(src, dst, &mut st.small_table, max_out as usize)
        } else {
            lz4_compress_slice(src, dst, &mut st.hash_table, max_out as usize)
        };
        match res {
            Some(n) => n as i32,
            None => -1,
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn lz4_decompress(src_ptr: u32, src_len: u32, dst_ptr: u32, raw_len: u32) -> i32 {
    let src = unsafe { core::slice::from_raw_parts(src_ptr as *const u8, src_len as usize) };
    let dst = unsafe { core::slice::from_raw_parts_mut(dst_ptr as *mut u8, raw_len as usize) };
    match lz4_decompress_slice(src, dst) {
        Ok(n) => n as i32,
        Err(e) => e,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zero_and_hash_checks() {
        let mut buf = vec![0u8; 65536];
        assert!(is_zero_slice(&buf));
        buf[65535] = 1;
        assert!(!is_zero_slice(&buf));
        let h = hash_chunk_64_slice(&buf);
        assert_ne!(h[0] | h[1], 0);
    }

    #[test]
    fn roundtrip_varied_patterns() {
        let mut small = [0u16; SMALL_HASH_SIZE];
        let mut table = [-1i32; HASH_SIZE];
        let mut out = vec![0u8; 70000];
        let mut dec = vec![0u8; 65536];

        // 1. All-same RLE (dist=1)
        let rle = vec![0x5Au8; 65536];
        let n = lz4_compress_small(&rle, &mut out, &mut small, 65472).unwrap();
        assert!(n < 512);
        assert_eq!(lz4_decompress_slice(&out[..n], &mut dec).unwrap(), 65536);
        assert_eq!(dec, rle);

        // 2. Small-period overlapping matches (dist=2,3,5,7,13,37)
        for period in [2usize, 3, 5, 7, 13, 37] {
            let mut pat = vec![0u8; 65536];
            for (i, b) in pat.iter_mut().enumerate() {
                *b = ((i % period) as u8).wrapping_mul(31).wrapping_add(7);
            }
            let n = lz4_compress_small(&pat, &mut out, &mut small, 65472).unwrap();
            assert!(n < 2048);
            assert_eq!(lz4_decompress_slice(&out[..n], &mut dec).unwrap(), 65536);
            assert_eq!(dec, pat);
        }

        // 3. Mixed pseudo-random + repeated structured guest RAM blocks (both small & large path)
        let mut ram = vec![0u8; 65536];
        let mut x: u32 = 0x12345678;
        for chunk in ram.chunks_mut(4096) {
            for i in 0..chunk.len() {
                if (i & 63) < 40 {
                    chunk[i] = (i & 255) as u8;
                } else {
                    x ^= x << 13;
                    x ^= x >> 17;
                    x ^= x << 5;
                    chunk[i] = x as u8;
                }
            }
        }
        let n1 = lz4_compress_small(&ram, &mut out, &mut small, 65472).unwrap();
        assert!(n1 < 40000);
        assert_eq!(lz4_decompress_slice(&out[..n1], &mut dec).unwrap(), 65536);
        assert_eq!(dec, ram);
        let n2 = lz4_compress_slice(&ram, &mut out, &mut table, 65472).unwrap();
        assert_eq!(lz4_decompress_slice(&out[..n2], &mut dec).unwrap(), 65536);
        assert_eq!(dec, ram);

        // 4. Rejects incompressible when max_out exceeded
        let mut noise = vec![0u8; 65536];
        for b in &mut noise {
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            *b = x as u8;
        }
        assert!(lz4_compress_small(&noise, &mut out, &mut small, 65472).is_none());

        // 5. Rejects truncated / corrupt streams
        assert!(lz4_decompress_slice(&out[..3], &mut dec).is_err());
        assert!(lz4_decompress_slice(&[0x10, 0x41, 0x00, 0x00], &mut dec[..16]).is_err());
    }
}
