//! `env.simd` (ADR 0026): the SIMD/FP instructions without memory accesses
//! that the regions do not translate inline normally use the interpreter
//! itself (`vetro_cpu::simd::exec_dp`) on the V registers, FPCR and FPSR of
//! `JitState`, without leaving the region. The semantics are therefore those
//! of the interpreter by construction (NaN, rounding, cumulative flags,
//! denormals, FZ, DN). Selected finite FP16 operations have an exact
//! fast path here with differential tests against that interpreter.
//!
//! General registers and NZCV stay in the region's variables: the caller
//! passes the general register read by the instruction (`x`) and NZCV
//! (`nzcv`), and receives the written general register or the new NZCV, as
//! [`io`] says.

use std::cell::RefCell;

use vetro_cpu::simd::{CopyOp, FpInsn, IntInsn, SimdInsn};
use vetro_cpu::{Cpu, Insn};

use crate::state::off;

/// What an instruction writes besides the V registers and FPSR.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Out {
    /// Nothing.
    None,
    /// The general register (31 = XZR, discarded): `env.simd` returns
    /// its value.
    X(u8),
    /// NZCV: `env.simd` returns it in bits 31:28.
    Nzcv,
}

/// General registers and NZCV of a SIMD/FP instruction without memory.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Io {
    /// General register read (31 = XZR).
    pub x_in: Option<u8>,
    /// Reads NZCV (condition of FCCMP/FCSEL).
    pub nzcv_in: bool,
    pub out: Out,
}

/// General registers and NZCV read and written by `i`.
pub fn io(i: &SimdInsn) -> Io {
    let none = Io { x_in: None, nzcv_in: false, out: Out::None };
    match *i {
        SimdInsn::Fp(f) => match f {
            FpInsn::FromInt { rn, .. } | FpInsn::MovFromGp { rn, .. } => Io { x_in: Some(rn), ..none },
            FpInsn::ToInt { rd, .. } | FpInsn::MovToGp { rd, .. } => Io { out: Out::X(rd), ..none },
            FpInsn::Cmp { .. } => Io { out: Out::Nzcv, ..none },
            FpInsn::CondCmp { .. } => Io { nzcv_in: true, out: Out::Nzcv, ..none },
            FpInsn::CondSel { .. } => Io { nzcv_in: true, ..none },
            _ => none,
        },
        SimdInsn::Int(IntInsn::Copy { op, rn, rd, .. }) => match op {
            CopyOp::DupGen | CopyOp::InsGen => Io { x_in: Some(rn), ..none },
            CopyOp::Umov | CopyOp::Smov => Io { out: Out::X(rd), ..none },
            _ => none,
        },
        _ => none,
    }
}

/// V0..V31 from the `JitState` format (little-endian, 16 bytes each).
#[inline]
fn copy_v_in(v: &mut [u128; 32], b: &[u8]) {
    assert_eq!(b.len(), 512);
    if cfg!(target_endian = "little") {
        // SAFETY: `v` is 512 bytes; on a little-endian host a u128 has in
        // memory the same bytes as the `JitState` format.
        unsafe { core::ptr::copy_nonoverlapping(b.as_ptr(), v.as_mut_ptr().cast::<u8>(), 512) };
    } else {
        for (r, d) in v.iter_mut().enumerate() {
            *d = u128::from_le_bytes(b[16 * r..16 * r + 16].try_into().unwrap());
        }
    }
}

/// V0..V31 in the `JitState` format.
#[inline]
fn copy_v_out(b: &mut [u8], v: &[u128; 32]) {
    assert_eq!(b.len(), 512);
    if cfg!(target_endian = "little") {
        // SAFETY: as in `copy_v_in`.
        unsafe { core::ptr::copy_nonoverlapping(v.as_ptr().cast::<u8>(), b.as_mut_ptr(), 512) };
    } else {
        for (r, s) in v.iter().enumerate() {
            b[16 * r..16 * r + 16].copy_from_slice(&s.to_le_bytes());
        }
    }
}

thread_local! {
    /// Scratch CPU: only the V registers, FPCR, FPSR, NZCV and the general
    /// register read are copied in and out.
    static SCRATCH: RefCell<Cpu> = RefCell::new(Cpu::new());
    /// Calls to [`exec`] from this thread.
    static CALLS: core::cell::Cell<u64> = const { core::cell::Cell::new(0) };
}

/// Calls to `env.simd` made so far by this thread: the tests use it to
/// check that the fast inline and runtime paths really work.
pub fn calls() -> u64 {
    CALLS.get()
}

thread_local! {
    /// With [`profile`] active: calls per instruction class.
    static PROFILE: RefCell<Option<crate::profile::Profile>> = const { RefCell::new(None) };
}

/// Counts per class the instructions executed by `env.simd` (for
/// measurements, `VETRO_JIT_PROFILE=1`).
pub fn profile(on: bool) {
    PROFILE.with_borrow_mut(|p| *p = on.then(crate::profile::Profile::default));
}

/// Report of the most frequent classes executed by `env.simd`.
pub fn profile_report(n: usize) -> Option<String> {
    PROFILE.with_borrow(|p| p.as_ref().map(|p| p.report(n)))
}

// QuartzCore's mask gradients use FP16 multiply and reciprocal refinement
// on short vectors. A finite half is a multiple of 2^-24, so its product
// is a multiple of 2^-48, with <=22 significant bits. Adding 2 or 3 to
// that product also fits exactly in f64 (at most 51 significant bits).
// Round once from that exact value, including subnormal and FPSR cases.
fn expand16(h: u16) -> f64 {
    let mag = h & 0x7fff;
    let value = if mag < 1024 {
        f64::from(mag) * (1.0 / 16777216.0)
    } else {
        f64::from_bits((u64::from(mag) << 42) + (1008u64 << 52))
    };
    if h >> 15 != 0 { -value } else { value }
}

fn narrow16(v: f64, flags: &mut u32) -> u16 {
    use vetro_cpu::simd::fp::{IXC, OFC, UFC};
    let bits = v.to_bits();
    let sign = ((bits >> 48) & 32768) as u16;
    if v == 0.0 {
        return sign;
    }
    let exp = ((bits >> 52) & 2047) as i32 - 1023;
    // A normal result below the top exponent needs a fixed shift.
    // Add half an ulp minus one, plus the retained low bit for ties
    // to even. Leave both underflow and overflow to the general path.
    if (-14..15).contains(&exp) {
        let abs = bits & (u64::MAX >> 1);
        if abs & ((1 << 42) - 1) != 0 {
            *flags |= IXC;
        }
        let rounded = abs - (1008u64 << 52) + ((1 << 41) - 1) + ((abs >> 42) & 1);
        return sign | (rounded >> 42) as u16;
    }
    if exp < -25 {
        *flags |= IXC | UFC;
        return sign;
    }
    let distance = 42.max(28 - exp);
    let value = (bits & ((1u64 << 52) - 1)) | (1u64 << 52);
    let rem = value & ((1u64 << distance) - 1);
    let midpoint = 1u64 << (distance - 1);
    let mut mantissa = value >> distance;
    if rem != 0 {
        *flags |= IXC;
        if exp < -14 {
            *flags |= UFC;
        }
        if rem > midpoint || rem == midpoint && mantissa & 1 == 1 {
            mantissa += 1;
        }
    }
    let magnitude = (((exp + 14).max(0) as u32) << 10) + mantissa as u32;
    if magnitude >= 0x7c00 {
        *flags |= IXC | OFC;
        return sign | 0x7c00;
    }
    sign | magnitude as u16
}

// x and y are finite. The product is exact. Use FastTwoSum to
// reject an inexact addition, even when only FPSR would differ.
#[inline]
fn mul_add16(acc: u16, x: u16, y: u16, flags: &mut u32) -> Option<u16> {
    if acc & 0x7c00 == 0x7c00 {
        return None;
    }
    let p = expand16(x) * expand16(y);
    let a = expand16(acc);
    let sum = a + p;
    let exact = if a.abs() >= p.abs() { sum - a == p } else { sum - p == a };
    exact.then(|| narrow16(sum, flags))
}

// Read only the input lanes, staging the whole result before writing
// anything. Handle exceptional multiply and step lanes individually.
// Unsupported operations leave all state for the normal interpreter.
fn half_vector(st: &mut [u8], i: FpInsn) -> bool {
    enum Op {
        Multiply,
        Add(bool),
        Accumulate(bool),
        Step(bool),
        Maximum(bool),
    }
    let reg = |r: u8| off::V as usize + 16 * r as usize;
    let mut result = [0u8; 16];
    let mut flags = 0;
    let (rd, rn, rm, lanes, broadcast, op) = match i {
        FpInsn::VThreeSame { half: true, scalar: false, u, a, opcode, rd, rn, rm, q, .. } => {
            let op = match (u, a, opcode) {
                (true, false, 0b11011) => Op::Multiply,
                (false, _, 0b11010) => Op::Add(a),
                (false, _, 0b11001) => Op::Accumulate(a),
                (false, _, 0b11111) => Op::Step(a),
                (false, _, 0b11000 | 0b11110) => Op::Maximum(!a),
                _ => return false,
            };
            (rd, rn, rm, if q { 8 } else { 4 }, None, op)
        }
        FpInsn::VIndexed { half: true, scalar: false, u: false, opcode, index, rd, rn, rm, q, .. } => {
            let op = match opcode {
                1 | 5 => Op::Accumulate(opcode == 5),
                9 => Op::Multiply,
                _ => return false,
            };
            (rd, rn, rm, if q { 8 } else { 4 }, Some(index as usize), op)
        }
        FpInsn::VPairScalar { half: true, a: false, opcode: 13, rn, rd, .. } => {
            (rd, rn, rn, 1, Some(1), Op::Add(false))
        }
        FpInsn::Dp2 { ty: 3, opcode, rm, rn, rd } => {
            let op = match opcode {
                0 => Op::Multiply,
                2 | 3 => Op::Add(opcode == 3),
                4..=7 => Op::Maximum(opcode & 1 == 0),
                _ => return false,
            };
            (rd, rn, rm, 1, None, op)
        }
        _ => return convert_half(st, i),
    };
    let word = |i: usize| u16::from_le_bytes([st[i], st[i + 1]]);
    let mut previous = 0;
    for j in 0..lanes {
        let x = word(reg(rn) + j * 2);
        let y = word(reg(rm) + broadcast.unwrap_or(j) * 2);
        // Graphics code often pads an H vector with three identical
        // lanes. The flags are cumulative and already included. Never
        // reuse a two-input result if the lane also reads its accumulator.
        let pair = u32::from(x) | (u32::from(y) << 16);
        if j != 0 && pair == previous && !matches!(op, Op::Accumulate(_)) {
            result[2 * j] = result[2 * j - 2];
            result[2 * j + 1] = result[2 * j - 1];
            continue;
        }
        previous = pair;
        if x & 0x7c00 == 0x7c00 || y & 0x7c00 == 0x7c00 {
            use vetro_cpu::simd::fp;
            let mut ctx = fp::Ctx::new(0);
            let bits = match op {
                Op::Multiply => fp::mul(fp::H, x as u64, y as u64, &mut ctx),
                Op::Step(sqrt) => fp::step_fused(fp::H, x as u64, y as u64, sqrt, &mut ctx),
                _ => return false,
            };
            flags |= ctx.flags;
            result[2 * j..2 * j + 2].copy_from_slice(&(bits as u16).to_le_bytes());
            continue;
        }
        let v = match op {
            Op::Multiply => narrow16(expand16(x) * expand16(y), &mut flags),
            // The sum or difference of two halves is exact in f64.
            Op::Add(subtract) => {
                let b = expand16(y);
                narrow16(expand16(x) + if subtract { -b } else { b }, &mut flags)
            }
            Op::Accumulate(subtract) => {
                let acc = word(reg(rd) + 2 * j);
                let Some(v) = mul_add16(acc, x ^ if subtract { 0x8000 } else { 0 }, y, &mut flags) else {
                    return false;
                };
                v
            }
            Op::Step(sqrt) => {
                let product = expand16(x) * expand16(y);
                narrow16(if sqrt { (3.0 - product) * 0.5 } else { 2.0 - product }, &mut flags)
            }
            Op::Maximum(max) => {
                // Sorting -0 below +0 also gives the correct signed tie.
                let key = |z: u16| if z & 0x8000 == 0 { z ^ 0x8000 } else { !z };
                if (key(x) > key(y)) == max { x } else { y }
            }
        };
        result[2 * j..2 * j + 2].copy_from_slice(&v.to_le_bytes());
    }
    commit_vector(st, reg(rd), result, flags)
}

// FCVT, FCVTL[2] and FCVTN[2]. Stage the output in case the source and
// destination alias. The upper narrowing form preserves the low half.
fn convert_half(st: &mut [u8], i: FpInsn) -> bool {
    let (rd, rn, narrow, high, n) = match i {
        FpInsn::Dp1 { ty: 0, opcode: 7, rn, rd } => (rd, rn, true, false, 1),
        FpInsn::Dp1 { ty: 3, opcode: 4, rn, rd } => (rd, rn, false, false, 1),
        FpInsn::VTwoMisc {
            u: false, sz: false, scalar: false, opcode: op @ (22 | 23), rn, rd, q, ..
        } => (rd, rn, op == 22, q, 4),
        _ => return false,
    };
    let dest = off::V as usize + 16 * rd as usize;
    let src = off::V as usize + 16 * rn as usize;
    let mut flags = 0;
    let mut result = [0; 16];
    let offset = if high { 8 } else { 0 };
    if narrow && high {
        result[..8].copy_from_slice(&st[dest..dest + 8]);
    }
    for j in 0..n {
        let half = 2 * j + offset;
        let single = 4 * j;
        if narrow {
            let pos = src + single;
            let value = f32::from_le_bytes(st[pos..pos + 4].try_into().unwrap());
            if !value.is_finite() {
                return false;
            }
            let h = narrow16(f64::from(value), &mut flags);
            result[half..half + 2].copy_from_slice(&h.to_le_bytes());
        } else {
            let pos = src + half;
            let h = u16::from_le_bytes(st[pos..pos + 2].try_into().unwrap());
            if h & 0x7c00 == 0x7c00 {
                return false;
            }
            let value = expand16(h) as f32;
            result[single..single + 4].copy_from_slice(&value.to_le_bytes());
        }
    }
    commit_vector(st, dest, result, flags)
}

fn commit_vector(st: &mut [u8], dest: usize, result: [u8; 16], flags: u32) -> bool {
    st[dest..dest + 16].copy_from_slice(&result);
    add_flags(st, flags);
    true
}

fn add_flags(st: &mut [u8], flags: u32) {
    if flags != 0 {
        let at = off::FPSR as usize;
        let old = u32::from_le_bytes(st[at..at + 4].try_into().unwrap());
        st[at..at + 4].copy_from_slice(&(old | flags).to_le_bytes());
    }
}

// Scalar comparisons and signed truncation in the QuartzCore mask
// loop return NZCV or a GPR. Normal FP mode only. Every finite half
// fits in i32 and widens exactly, including both signed zeros.
fn half_scalar(st: &mut [u8], op: FpInsn, x: u64) -> Option<u64> {
    use vetro_cpu::simd::fp::{IXC, Rounding};
    let raw = |rn: u8| {
        let i = off::V as usize + 16 * rn as usize;
        u16::from_le_bytes([st[i], st[i + 1]])
    };
    let finite = |rn| {
        let h = raw(rn);
        (h & 0x7c00 != 0x7c00).then(|| expand16(h))
    };
    let mut flags = 0;
    let put = |st: &mut [u8], rd: u8, h: u16, flags| {
        commit_vector(st, off::V as usize + 16 * rd as usize, (h as u128).to_le_bytes(), flags);
        Some(0)
    };
    match op {
        FpInsn::Dp3 { ty: 3, neg_a, neg_n, ra, rn, rm, rd } => {
            let (n, m) = (raw(rn), raw(rm));
            if n & 0x7c00 == 0x7c00 || m & 0x7c00 == 0x7c00 {
                return None;
            }
            let h = mul_add16(raw(ra) ^ ((neg_a as u16) << 15), n ^ ((neg_n as u16) << 15), m, &mut flags)?;
            put(st, rd, h, flags)
        }
        FpInsn::Dp2 { ty: 3, opcode: 1, rn, rm, rd } => {
            let (n, m) = (finite(rn)?, finite(rm)?);
            if m == 0.0 {
                return None;
            }
            // After normalization a quotient of two half significands
            // has denominator below 4096. Its distance to an 11-bit
            // rounding boundary is either zero or far larger than a
            // binary64 ulp. An exact tie is representable in binary64.
            let h = narrow16(n / m, &mut flags);
            put(st, rd, h, flags)
        }
        FpInsn::FromInt { ty: 3, sf: false, unsigned, fbits: 0, rn, rd } => {
            let input = if rn == 31 { 0 } else { x as u32 };
            let v = if unsigned { f64::from(input) } else { f64::from(input as i32) };
            let h = narrow16(v, &mut flags);
            put(st, rd, h, flags)
        }
        FpInsn::VTwoMisc { half: true, scalar: true, a: false, u, opcode: 29, rn, rd, .. } => {
            let input = raw(rn);
            let v = if u { f64::from(input) } else { f64::from(input as i16) };
            let h = narrow16(v, &mut flags);
            put(st, rd, h, flags)
        }
        FpInsn::Cmp { ty: 3, rn, rm, zero, .. } => {
            let a = finite(rn)?;
            let b = if zero { 0.0 } else { finite(rm)? };
            Some(
                if a == b {
                    6
                } else if a < b {
                    8
                } else {
                    2
                } << 28,
            )
        }
        FpInsn::ToInt { ty: 3, sf, unsigned: false, rounding: Rounding::Zero, fbits: 0, rn, rd } => {
            let a = finite(rn)?;
            let truncated = a as i32;
            if f64::from(truncated) != a {
                add_flags(st, IXC);
            }
            Some(if rd == 31 {
                0
            } else if sf {
                truncated as u64
            } else {
                truncated as u32 as u64
            })
        }
        _ => None,
    }
}

// Positive normal H and S inputs can index the ARM integer estimate
// table directly. The leading 1 and either seven or eight fraction
// bits form the fixed point argument, according to exponent parity.
// Keep both lane widths constant so Wasm needs no variable u128 shifts.
#[inline]
fn root_lane<const H: bool>(bits: u32, ctx: &mut vetro_cpu::simd::fp::Ctx) -> u32 {
    use vetro_cpu::simd::fp;
    let (shift, limit, bias) = if H { (10, 31, 44) } else { (23, 255, 380) };
    let exp = bits >> shift;
    if exp == 0 || exp >= limit {
        if bits == 0 {
            ctx.flags |= fp::DZC;
            return limit << shift;
        }
        return fp::rsqrt_estimate(if H { fp::H } else { fp::S }, u64::from(bits), ctx) as u32;
    }
    let index = (256 | ((bits >> (shift - 8)) & 255)) >> (exp & 1);
    let frac = (fp::unsigned_rsqrt_estimate(index << 23) >> 23) & 255;
    ((bias - exp) >> 1) << shift | (frac << (shift - 8))
}

// The QuartzCore mask path uses FRSQRTE on short vectors. Read the
// source before writing any lane (Rd can be Rn). The ordinary FP routines
// handle all modes and exceptions without staging all 32 vector registers.
fn estimate(st: &mut [u8], op: FpInsn, fpcr: u32) -> bool {
    use vetro_cpu::simd::fp;
    let FpInsn::VTwoMisc { half, scalar, q, u, a: true, sz, opcode: 0b11101, rn, rd } = op else {
        return false;
    };
    if u && (half || !sz) && fpcr == 0 {
        let pos = off::V as usize + 16 * rn as usize;
        let mut result = [0; 16];
        let mut ctx = fp::Ctx::new(0);
        let len = if q { 16 } else { 8 };
        if half {
            for j in (0..if scalar { 2 } else { len }).step_by(2) {
                let x = u16::from_le_bytes(st[pos + j..pos + j + 2].try_into().unwrap());
                let y = root_lane::<true>(u32::from(x), &mut ctx) as u16;
                result[j..j + 2].copy_from_slice(&y.to_le_bytes());
            }
        } else {
            for j in (0..if scalar { 4 } else { len }).step_by(4) {
                let x = u32::from_le_bytes(st[pos + j..pos + j + 4].try_into().unwrap());
                let y = root_lane::<false>(x, &mut ctx);
                result[j..j + 4].copy_from_slice(&y.to_le_bytes());
            }
        }
        return commit_vector(st, off::V as usize + 16 * rd as usize, result, ctx.flags);
    }
    let f = if half {
        fp::H
    } else if sz {
        fp::D
    } else {
        fp::S
    };
    let width = if scalar {
        f.n
    } else if q {
        128
    } else {
        64
    };
    let pos = off::V as usize + 16 * rn as usize;
    let v = u128::from_le_bytes(st[pos..pos + 16].try_into().unwrap());
    let mut result = 0u128;
    let mut ctx = fp::Ctx::new(fpcr);
    let mask = ((1u128 << f.n) - 1) as u64;
    let mut bit = 0;
    while bit < width {
        let x = (v >> bit) as u64 & mask;
        let y = if u { fp::rsqrt_estimate(f, x, &mut ctx) } else { fp::recip_estimate(f, x, &mut ctx) };
        result |= (y as u128) << bit;
        bit += f.n;
    }
    commit_vector(st, off::V as usize + 16 * rd as usize, result.to_le_bytes(), ctx.flags)
}

// Single precision reciprocal refinement. A product needs at most 48
// significant bits. Only use the double sum if FastTwoSum confirms it
// is exact, to avoid a second rounding near a half-way point. On
// cancellation the least possible nonzero magnitude is well above the
// smallest normal float. Handle unusual inputs per lane, since unused
// lanes of a graphics vector often hold infinity or NaN.
fn refinement(st: &mut [u8], op: FpInsn) -> bool {
    use vetro_cpu::simd::fp;
    let FpInsn::VThreeSame { half: false, sz: false, scalar, q, u: false, a: sqrt, opcode: 31, rn, rm, rd } =
        op
    else {
        return false;
    };
    let reg = |r: u8| off::V as usize + 16 * r as usize;
    let mut result = [0; 16];
    let mut ctx = fp::Ctx::new(0);
    for j in 0..if scalar {
        1
    } else if q {
        4
    } else {
        2
    } {
        let lane = |r| {
            let at = reg(r) + j * 4;
            u32::from_le_bytes(st[at..at + 4].try_into().unwrap())
        };
        let (x, y) = (lane(rn), lane(rm));
        let product = f64::from(f32::from_bits(x)) * f64::from(f32::from_bits(y));
        let base: f64 = if sqrt { 3.0 } else { 2.0 };
        let delta = base - product;
        let exact = if product.abs() >= base { delta + product == base } else { base - delta == product };
        let value = if sqrt { delta * 0.5 } else { delta };
        let rounded = value as f32;
        let bits = if exact && rounded.is_finite() {
            if f64::from(rounded) != value {
                ctx.flags |= fp::IXC;
            }
            rounded.to_bits()
        } else {
            fp::step_fused(fp::S, x as u64, y as u64, sqrt, &mut ctx) as u32
        };
        result[4 * j..4 * j + 4].copy_from_slice(&bits.to_le_bytes());
    }
    commit_vector(st, reg(rd), result, ctx.flags)
}

// The FP interpreter touches at most three vector inputs and one
// destination, including the accumulator or preserved lanes of Vd.
// Keep the full register snapshot only for profiling and non-FP helpers.
fn fp_inputs(cpu: &mut Cpu, st: &[u8], i: FpInsn) -> Option<u8> {
    use FpInsn::*;
    let mut load = |r: u8| {
        let o = off::V as usize + 16 * r as usize;
        cpu.v[r as usize] = u128::from_le_bytes(st[o..o + 16].try_into().unwrap());
    };
    match i {
        Dp1 { rn, rd, .. } | VPairScalar { rn, rd, .. } | VAcross { rn, rd, .. } => {
            load(rn);
            Some(rd)
        }
        Dp2 { rn, rm, rd, .. } | CondSel { rn, rm, rd, .. } => {
            load(rn);
            load(rm);
            Some(rd)
        }
        Dp3 { rn, rm, ra, rd, .. } => {
            load(rn);
            load(rm);
            load(ra);
            Some(rd)
        }
        Cmp { rn, rm, .. } | CondCmp { rn, rm, .. } => {
            load(rn);
            load(rm);
            None
        }
        ToInt { rn, .. } | MovToGp { rn, .. } => {
            load(rn);
            None
        }
        Imm { rd, .. } | FromInt { rd, .. } => Some(rd),
        MovFromGp { rd, .. } => {
            load(rd);
            Some(rd)
        }
        VThreeSame { rn, rm, rd, .. } | VIndexed { rn, rm, rd, .. } => {
            load(rn);
            load(rm);
            load(rd);
            Some(rd)
        }
        VTwoMisc { rn, rd, .. } | VFixed { rn, rd, .. } => {
            load(rn);
            load(rd);
            Some(rd)
        }
    }
}

// env.simd often sees the same few instructions for every pixel.
// Decoding and register usage depend only on the complete instruction
// word. The cache holds no guest data, addresses or floating-point state.
#[inline]
fn decoded(word: u32) -> (SimdInsn, Io) {
    type Entry = core::cell::Cell<Option<(u32, SimdInsn, Io)>>;
    thread_local! {
        static CACHE: [Entry; 256] = const { [const {Entry::new(None)}; 256] };
    }
    CACHE.with(|entries| {
        let slot = &entries[(word.wrapping_mul(0x9e3779b1) >> 24) as usize];
        if let Some((tag, i, io)) = slot.get()
            && word == tag
        {
            return (i, io);
        }
        let Insn::Simd(i) = vetro_cpu::decode(word) else {
            panic!("env.simd with a non-SIMD instruction: {word:#010x}");
        };
        let regs = io(&i);
        slot.set(Some((word, i, regs)));
        (i, regs)
    })
}

// Zero is never a SIMD instruction. This private request uses the
// existing helper ABI. Return 0 without side effects for ordinary
// execution of the six instructions, 1 after committing their result.
pub(crate) const ROOT_STEPS: u32 = 0;

#[derive(Clone, Copy)]
struct Root {
    estimate: u16,
    result: u16,
    correction: u16,
    flags: u32,
}

fn root_result(input: u16) -> Root {
    use vetro_cpu::simd::fp::{self, H};
    let mut ctx = fp::Ctx::new(0);
    let x = u64::from(input);
    let estimate = fp::rsqrt_estimate(H, x, &mut ctx);
    // FRSQRTE preceded this sequence. Its flags do not belong to it.
    ctx.flags = 0;
    let square = fp::mul(H, estimate, estimate, &mut ctx);
    let step = fp::step_fused(H, x, square, true, &mut ctx);
    let y = fp::mul(H, step, estimate, &mut ctx);
    let square = fp::mul(H, y, y, &mut ctx);
    let correction = fp::step_fused(H, x, square, true, &mut ctx);
    let result = fp::mul(H, y, correction, &mut ctx);
    Root { estimate: estimate as u16, result: result as u16, correction: correction as u16, flags: ctx.flags }
}

fn root_steps(st: &mut [u8], regs: u64) -> bool {
    use std::cell::Cell;
    thread_local! {
        // Indexed by all 16 input bits. Each worker populates just
        // the values it encounters, once, with ARM reference arithmetic.
        static TABLE: Box<[Cell<Option<Root>>]> = (0..65536).map(|_| Cell::new(None)).collect();
    }
    let reg = |r: u64| off::V as usize + 16 * (r as usize & 31);
    let (src, dst, tmp) = (reg(regs), reg(regs >> 5), reg(regs >> 10));
    let mode = off::FPCR as usize;
    if st[mode..mode + 4] != [0; 4] || PROFILE.with_borrow(Option::is_some) {
        return false;
    }
    TABLE.with(|table| {
        let mut y = [0; 16];
        let mut t = [0; 16];
        let mut flags = 0;
        for i in (0..8).step_by(2) {
            let read = |r: usize| u16::from_le_bytes([st[r + i], st[r + i + 1]]);
            let x = read(src);
            let slot = &table[x as usize];
            let entry = slot.get().unwrap_or_else(|| {
                let v = root_result(x);
                slot.set(Some(v));
                v
            });
            if read(dst) != entry.estimate {
                return false;
            }
            y[i..i + 2].copy_from_slice(&entry.result.to_le_bytes());
            t[i..i + 2].copy_from_slice(&entry.correction.to_le_bytes());
            flags |= entry.flags;
        }
        st[tmp..tmp + 16].copy_from_slice(&t);
        commit_vector(st, dst, y, flags)
    })
}

/// `env.simd(state, word, x, nzcv) -> value`: executes instruction `word`
/// (SIMD/FP without memory) on the `JitState` at `mem[at..]`, whose V
/// registers must be valid (`v_valid`). Returns the written general register
/// or NZCV ([`Out`]), otherwise 0.
pub fn exec(mem: &mut [u8], at: usize, word: u32, x: u64, nzcv: u32) -> u64 {
    if word == ROOT_STEPS {
        let hit = root_steps(&mut mem[at..at + off::SIZE], x);
        if hit {
            CALLS.set(CALLS.get() + 1);
        }
        return u64::from(hit);
    }
    let (i, io) = decoded(word);
    CALLS.set(CALLS.get() + 1);
    let profiling = PROFILE.with_borrow_mut(|p| {
        if let Some(p) = p {
            p.note(word, None);
        }
        p.is_some()
    });
    let st = &mut mem[at..at + off::SIZE];
    let rd32 = |st: &[u8], o: u32| u32::from_le_bytes(st[o as usize..o as usize + 4].try_into().unwrap());
    if !profiling && let SimdInsn::Fp(op) = i {
        let mode = rd32(st, off::FPCR);
        if matches!(op, FpInsn::VTwoMisc { opcode: 29, .. }) && estimate(st, op, mode) {
            return 0;
        }
        if mode == 0 {
            if half_vector(st, op) || refinement(st, op) {
                return 0;
            }
            if let Some(value) = half_scalar(st, op, x) {
                return value;
            }
        }
    }
    SCRATCH.with_borrow_mut(|cpu| {
        let v = off::V as usize;
        let partial = match i {
            SimdInsn::Fp(op) if !profiling => Some(fp_inputs(cpu, st, op)),
            _ => {
                copy_v_in(&mut cpu.v, &st[v..v + 512]);
                None
            }
        };
        cpu.fpcr = rd32(st, off::FPCR);
        cpu.fpsr = rd32(st, off::FPSR);
        cpu.nzcv = nzcv;
        if let Some(rn) = io.x_in {
            cpu.set_x(rn, x);
        }
        if profiling {
            let before = cpu.clone();
            vetro_cpu::simd::exec_dp(cpu, i);
            if let Some(r) = crate::profile::fp_reason(word, &before, Some(cpu.fpsr)) {
                PROFILE.with_borrow_mut(|p| p.as_mut().map(|p| p.note_fp(word, r)));
            }
        } else {
            vetro_cpu::simd::exec_dp(cpu, i);
        }
        match partial {
            Some(Some(rd)) => {
                let o = v + 16 * rd as usize;
                st[o..o + 16].copy_from_slice(&cpu.v[rd as usize].to_le_bytes());
            }
            Some(None) => {}
            None => copy_v_out(&mut st[v..v + 512], &cpu.v),
        }
        let f = off::FPSR as usize;
        st[f..f + 4].copy_from_slice(&cpu.fpsr.to_le_bytes());
        match io.out {
            Out::None => 0,
            Out::X(rd) => cpu.xr(rd),
            Out::Nzcv => cpu.nzcv as u64,
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::JitState;

    fn run(cpu: &Cpu, word: u32, x: u64) -> (JitState, u64) {
        let mut s = JitState::from_cpu(cpu);
        for (d, v) in s.v.iter_mut().zip(&cpu.v) {
            *d = [*v as u64, (*v >> 64) as u64];
        }
        let mut mem = vec![0u8; 16 + off::SIZE];
        s.store(&mut mem, 16);
        let r = exec(&mut mem, 16, word, x, cpu.nzcv);
        (JitState::load(&mem, 16), r)
    }

    /// Same registers and flags as the interpreter (encodings from tools/a64asm.sh).
    #[test]
    fn same_as_interpreter() {
        let mut cpu = Cpu::new();
        cpu.v[1] = 0x3ff0_0000_0000_0000; // 1.0
        cpu.v[2] = 0x3fb9_9999_9999_999a; // 0.1
        cpu.x[3] = 7;
        // fadd d0, d1, d2 (inexact: IXC); fcmp d1, d2; scvtf d4, x3;
        // fcvtzs x5, d1
        for (w, x) in [(0x1e622820u32, 0), (0x1e622020, 0), (0x9e620064, 7), (0x9e780025, 0)] {
            let (s, r) = run(&cpu, w, x);
            let mut want = cpu.clone();
            let Insn::Simd(i) = vetro_cpu::decode(w) else { unreachable!() };
            vetro_cpu::simd::exec_dp(&mut want, i);
            for (a, b) in s.v.iter().zip(&want.v) {
                assert_eq!(a[0] as u128 | (a[1] as u128) << 64, *b, "{w:#x}");
            }
            assert_eq!(s.fpsr, want.fpsr, "{w:#x}");
            match io(&i).out {
                Out::None => assert_eq!(r, 0),
                Out::X(rd) => assert_eq!(r, want.xr(rd)),
                Out::Nzcv => assert_eq!(r as u32, want.nzcv),
            }
        }
    }

    #[test]
    fn root_steps_match_arm_for_all_half_inputs_and_reject_stale_estimates() {
        let mut cpu = Cpu::new();
        let regs = 16 | 5 << 5 | 7 << 10;
        let steps = [0x2e451ca7, 0x0ec73e07, 0x2e451ce5, 0x2e451ca7, 0x0ec73e07, 0x2e471ca5].map(|word| {
            let Insn::Simd(i) = vetro_cpu::decode(word) else { unreachable!() };
            i
        });
        let Insn::Simd(estimate) = vetro_cpu::decode(0x2ef9da05) else { unreachable!() };
        for base in (0..65536u32).step_by(4) {
            cpu.v[16] = (0..4).fold(0, |v, j| v | (u128::from(base + j) << (j * 16)));
            vetro_cpu::simd::exec_dp(&mut cpu, estimate);
            cpu.v[5] |= u128::MAX << 64;
            cpu.v[7] = u128::MAX;
            cpu.fpsr = 1 << 27;
            let (s, r) = run(&cpu, ROOT_STEPS, regs);
            assert_eq!(r, 1);
            for i in steps {
                vetro_cpu::simd::exec_dp(&mut cpu, i);
            }
            for d in [5, 7, 16] {
                assert_eq!(s.v[d], [cpu.v[d] as u64, (cpu.v[d] >> 64) as u64], "input {base}");
            }
            assert_eq!(s.fpsr, cpu.fpsr, "flags for {base}");
        }
        for mode in [0, 1 << 22] {
            vetro_cpu::simd::exec_dp(&mut cpu, estimate);
            cpu.fpcr = mode;
            if mode == 0 {
                cpu.v[5] ^= 1 << 48;
            }
            let (s, r) = run(&cpu, ROOT_STEPS, regs);
            assert_eq!(r, 0);
            assert_eq!(s.fpsr, cpu.fpsr);
            for d in [5, 7, 16] {
                assert_eq!(s.v[d], [cpu.v[d] as u64, (cpu.v[d] >> 64) as u64]);
            }
        }
    }

    #[test]
    fn direct_root_tables_match_all_halves_and_single_precision_boundaries() {
        use vetro_cpu::simd::fp;
        fn check<const H: bool>(x: u32) {
            let mut reference = fp::Ctx::new(0);
            let want = fp::rsqrt_estimate(if H { fp::H } else { fp::S }, x as u64, &mut reference);
            let mut fast = fp::Ctx::new(0);
            let got = root_lane::<H>(x, &mut fast);
            assert_eq!((u64::from(got), fast.flags), (want, reference.flags), "{x:#x}");
        }
        for n in 0..=u16::MAX as u32 {
            check::<true>(n);
            let x = n << 15;
            check::<false>(x);
            check::<false>(x | 0x7fff);
            check::<false>(x | 0x80000000);
        }
    }

    #[test]
    fn half_division_matches_arm_at_rounding_boundaries() {
        use vetro_cpu::simd::fp;
        let mut st = [0; off::SIZE];
        let op = FpInsn::Dp2 { ty: 3, opcode: 1, rn: 0, rm: 1, rd: 0 };
        let v = off::V as usize;
        let f = off::FPSR as usize;
        for m in [0x0001u16, 0x03ff, 0x0400, 0x3800, 0x3c01, 0x4200, 0x6400, 0xfbff] {
            st[v + 16..v + 18].copy_from_slice(&m.to_le_bytes());
            for n in 0u16..0x7c00 {
                st[v..v + 2].copy_from_slice(&n.to_le_bytes());
                st[f..f + 4].fill(0);
                assert_eq!(half_scalar(&mut st, op, 0), Some(0));
                let mut ctx = fp::Ctx::new(0);
                let want = fp::div(fp::H, n.into(), m.into(), &mut ctx);
                let got = u16::from_le_bytes(st[v..v + 2].try_into().unwrap());
                let flags = u32::from_le_bytes(st[f..f + 4].try_into().unwrap());
                assert_eq!((got, flags), (want as u16, ctx.flags), "{n:x}/{m:x}");
            }
        }
        // Zero denominators and special operands must fall back intact.
        for (n, m) in [(0x3c00u16, 0u16), (0, 0x8000), (0, 0x7c00), (0x7e01, 0x3c00)] {
            st[v..v + 2].copy_from_slice(&n.to_le_bytes());
            st[v + 16..v + 18].copy_from_slice(&m.to_le_bytes());
            let before = st;
            assert_eq!(half_scalar(&mut st, op, 0), None);
            assert_eq!(st, before);
        }
    }

    #[test]
    fn fp_scalar_results_flags_and_register_inputs_match() {
        let mut cpu = Cpu::new();
        let mut seed = 0x5ba9_4a02_b648_c125u64;
        for n in 0..2048 {
            let mut next = || {
                seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
                seed
            };
            for v in &mut cpu.v {
                *v = (u128::from(next()) << 64) | u128::from(next());
            }
            cpu.x[3] = if n % 4 == 0 { next() } else { next() as i16 as u64 };
            cpu.nzcv = (n & 15) << 28;
            cpu.fpsr = (n & 31) | 0x0800_0000;
            cpu.fpcr = [0, 0, 0, 1 << 19, 1 << 22, 2 << 22, 1 << 24, 1 << 25][n as usize % 8];
            // Compare, compare-to-zero, conditional compare/select,
            // signed conversion, min/max, GP inputs and upper lane moves.
            for word in [
                0x1ee720a0, 0x1ee022c8, 0x1ee42300, 0x1ee724a4, 0x1ee54ce0, 0x1ef8000b, 0x9ef8000b,
                0x1ef8001f, 0x1ef07800,
                // Half-precision fused operations with both signs and aliases,
                // FDIV, and scalar GP and vector signed/unsigned conversions.
                0x1fc30b18, 0x1fc38b18, 0x1fe30b18, 0x1fe38b18, 0x1fc30b03, 0x1ef71b18, 0x1ee20064,
                0x1ee30064, 0x1ee203e4, 0x5e79dab5, 0x7e79da73, 0x1ee568a5, 0x9e620064, 0x9e780025,
                0x9eaf0064, 0x9eae0085,
            ] {
                let Insn::Simd(i) = vetro_cpu::decode(word) else { panic!("{word:x}") };
                let mut expected = cpu.clone();
                vetro_cpu::simd::exec_dp(&mut expected, i);
                let (s, r) = run(&cpu, word, cpu.x[3]);
                assert_eq!(s.fpsr, expected.fpsr, "{word:x} {n}");
                let result = match io(&i).out {
                    Out::None => 0,
                    Out::X(rd) => expected.xr(rd),
                    Out::Nzcv => expected.nzcv as u64,
                };
                assert_eq!(r, result, "{word:x} {n}");
                for (s, &v) in s.v.iter().zip(&expected.v) {
                    assert_eq!(s[0] as u128 | (s[1] as u128) << 64, v, "{word:x} {n}");
                }
            }
        }
    }

    #[test]
    fn half_results_and_cumulative_flags_match_arm() {
        use vetro_cpu::simd::fp::{Ctx, H, mul, step_fused};
        for x in 0..=u16::MAX {
            if x & 0x7c00 == 0x7c00 {
                continue;
            }
            let mut flags = 0;
            assert_eq!(narrow16(expand16(x), &mut flags), x);
            assert_eq!(flags, 0);
            let mixed = (x.wrapping_mul(24593) ^ 0x749d).rotate_right(5);
            for y in [mixed, 0x8000, 0x3800, 0x0001, 0x7bff, 0xbc00] {
                if y & 0x7c00 == 0x7c00 {
                    continue;
                }
                let p = expand16(x) * expand16(y);
                for (idx, v) in [p, 2.0 - p, (3.0 - p) * 0.5].into_iter().enumerate() {
                    let mut reference = Ctx::new(0);
                    let want = if idx == 0 {
                        mul(H, x as u64, y as u64, &mut reference)
                    } else {
                        step_fused(H, x as u64, y as u64, idx == 2, &mut reference)
                    };
                    let mut flags = 0;
                    let got = narrow16(v, &mut flags);
                    assert_eq!((got, flags), (want as u16, reference.flags), "{x:#x} {y:#x} {idx}");
                }
            }
        }
    }

    #[test]
    fn half_vectors_cover_aliases_and_fallback() {
        let mut cpu = Cpu::new();
        let mut seed = 0x32353277cdef3729u64;
        for n in 0..1024 {
            for v in &mut cpu.v {
                let mut next = || {
                    seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
                    seed
                };
                *v = (next() as u128) << 64 | next() as u128;
            }
            if n % 4 == 1 {
                // Same (x,y) in lanes 1..3, including infinities and
                // signed zeros. Leave V6 distinct to check FMLA aliases.
                let repeated = [0x7c00, 0x8000, 0x7e01, 0x3800, 0x0001, 0x3c00][n / 4 % 6];
                for r in [5, 7, 16] {
                    cpu.v[r] = (cpu.v[r] & 0xffff) | repeated * 0x0001_0001_0001_0000u128;
                }
            }
            cpu.fpcr = if n % 4 == 0 { 1 << 22 } else { 0 };
            cpu.fpsr = 0x0800_0001;
            for word in [
                0x2e451ca7, 0x0ec73e07, 0x0e473e07, 0x2e451ce5, 0x0f0590c5, 0x0e4d0400, 0x0ecf0400,
                0x0e461484, 0x0ec614e7, 0x0f0810e6, 0x0f1850e6, 0x0e2168e7, 0x0e2178a5, 0x0e480ce0,
                0x5e30d8e7, 0x1ee52800, 0x1e23c0a5, 0x1ee240a5, 0x2ea1d8f0, 0x2ef9d8e7, 0x6ee1d8f0,
                0x0ea1d8f0, 0x7ea1d8e7, 0x0eb3fed3, 0x0e33fed3, 0x5eb3fed3, 0x5e33fed3, 0x1fc30b18,
                0x1f410800, 0x1ef07800, 0x1ee54ce0, 0x5e79dab5,
            ] {
                for w in [word, if word & 0x10000000 == 0 { word | (1 << 30) } else { word }] {
                    let Insn::Simd(i) = vetro_cpu::decode(w) else { panic!("{w:x}") };
                    let mut expected = cpu.clone();
                    vetro_cpu::simd::exec_dp(&mut expected, i);
                    let (s, _) = run(&cpu, w, 0);
                    assert_eq!(s.fpsr, expected.fpsr, "{w:x}");
                    for (s, &v) in s.v.iter().zip(&expected.v) {
                        assert_eq!(s[0] as u128 | (s[1] as u128) << 64, v, "{w:x}");
                    }
                }
            }
        }
    }
}
