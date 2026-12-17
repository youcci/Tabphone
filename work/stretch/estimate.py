from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src/helper.rs')
s=Path('stretch/prebridge/helper.rs').read_text()
i=s.index('// The QuartzCore mask path')
s=s[:i]+'''// Positive normal H and S inputs can index the ARM integer estimate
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

''' + s[i:]
a=s.index('    let f = if half {',s.index('fn estimate('))
s=s[:a]+'''    if u && (half || !sz) && fpcr == 0 {
        let pos = off::V as usize + 16 * rn as usize;
        let mut result = [0; 16];
        let mut ctx = fp::Ctx::new(0);
        let len = if q { 16 } else { 8 };
        if half {
            for j in (0..if scalar { 2 } else { len }).step_by(2) {
                let x = u16::from_le_bytes(st[pos+j..pos+j+2].try_into().unwrap());
                let y = root_lane::<true>(u32::from(x), &mut ctx) as u16;
                result[j..j+2].copy_from_slice(&y.to_le_bytes());
            }
        } else {
            for j in (0..if scalar { 4 } else { len }).step_by(4) {
                let x = u32::from_le_bytes(st[pos+j..pos+j+4].try_into().unwrap());
                let y = root_lane::<false>(x, &mut ctx);
                result[j..j+4].copy_from_slice(&y.to_le_bytes());
            }
        }
        return commit_vector(st, off::V as usize + 16 * rd as usize, result, ctx.flags);
    }
''' +s[a:]
s=s.replace('''        if mode == 0 {
            if half_vector''','''        if matches!(op, FpInsn::VTwoMisc { opcode: 29, .. }) && estimate(st, op, mode) {
            return 0;
        }
        if mode == 0 {
            if half_vector''').replace('''        if estimate(st, op, mode) {
            return 0;
        }
''','')
s=s.replace('''    #[test]
    fn fp_scalar_results_flags_and_register_inputs_match''','''    #[test]
    fn direct_root_tables_match_all_halves_and_single_precision_boundaries() {
        use vetro_cpu::simd::fp;
        fn check<const H: bool>(x: u32) {
            let mut reference = fp::Ctx::new(0);
            let want = fp::rsqrt_estimate(if H { fp::H } else { fp::S }, x as u64, &mut reference);
            let mut fast = fp::Ctx::new(0);
            let got = root_lane::<H>(x, &mut fast);
            assert_eq!((u64::from(got),fast.flags), (want,reference.flags), "{x:#x}");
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
    fn fp_scalar_results_flags_and_register_inputs_match''')
src.write_text(s)
