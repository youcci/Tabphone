// Single precision reciprocal refinement. A product needs at most 48
// significant bits. Only use the double sum if FastTwoSum confirms it
// is exact, to avoid a second rounding near a half-way point. On
// cancellation the least possible nonzero magnitude is well above the
// smallest normal float. Handle unusual inputs per lane, since unused
// lanes of a graphics vector often hold infinity or NaN.
fn refinement(st: &mut [u8], op: FpInsn) -> bool {
    use vetro_cpu::simd::fp;
    let FpInsn::VThreeSame { half:false, sz:false, scalar, q, u:false, a:sqrt, opcode:31, rn, rm, rd } = op else {
        return false;
    };
    let reg = |r:u8| off::V as usize + 16 * r as usize;
    let mut result = [0;16];
    let mut ctx=fp::Ctx::new(0);
    for j in 0..if scalar {1} else if q {4} else {2} {
        let lane = |r| {
            let at = reg(r) + j*4;
            u32::from_le_bytes(st[at..at+4].try_into().unwrap())
        };
        let (x,y) = (lane(rn),lane(rm));
        let product = f64::from(f32::from_bits(x)) * f64::from(f32::from_bits(y));
        let base:f64 = if sqrt {3.0} else {2.0};
        let delta = base - product;
        let exact = if product.abs() >= base {delta + product == base} else {base - delta == product};
        let value = if sqrt {delta*0.5} else {delta};
        let rounded = value as f32;
        let bits = if exact && rounded.is_finite() {
            if f64::from(rounded) != value { ctx.flags |= fp::IXC; }
            rounded.to_bits()
        } else {
            fp::step_fused(fp::S, x as u64, y as u64, sqrt, &mut ctx) as u32
        };
        result[4*j..4*j+4].copy_from_slice(&bits.to_le_bytes());
    }
    commit_vector(st,reg(rd),result,ctx.flags)
}

// The FP interpreter touches at most three vector inputs and one
// destination, including the accumulator or preserved lanes of Vd.
// Keep the full register snapshot only for profiling and non-FP helpers.
fn fp_inputs(cpu: &mut Cpu, st: &[u8], i: FpInsn) -> Option<u8> {
    use FpInsn::*;
    let mut load = |r: u8| {
        let o=off::V as usize+16*r as usize;
        cpu.v[r as usize]=u128::from_le_bytes(st[o..o+16].try_into().unwrap());
    };
    match i {
        Dp1{rn,rd,..} | VPairScalar{rn,rd,..} | VAcross{rn,rd,..} => {load(rn);Some(rd)}
        Dp2{rn,rm,rd,..} | CondSel{rn,rm,rd,..} => {load(rn);load(rm);Some(rd)}
        Dp3{rn,rm,ra,rd,..} => {load(rn);load(rm);load(ra);Some(rd)}
        Cmp{rn,rm,..} | CondCmp{rn,rm,..} => {load(rn);load(rm);None}
        ToInt{rn,..} | MovToGp{rn,..} => {load(rn);None}
        Imm{rd,..} | FromInt{rd,..} => Some(rd),
        MovFromGp{rd,..} => {load(rd);Some(rd)}
        VThreeSame{rn,rm,rd,..} | VIndexed{rn,rm,rd,..} => {load(rn);load(rm);load(rd);Some(rd)}
        VTwoMisc{rn,rd,..} | VFixed{rn,rd,..} => {load(rn);load(rd);Some(rd)}
    }
}

