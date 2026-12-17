from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src/helper.rs')
s=Path('stretch/preclose/helper.rs').read_text()
s=s.replace('                2 | 3 => Op::Add(opcode == 3),','                2 | 3 => Op::Add(opcode == 3),\n                4..=7 => Op::Maximum(opcode & 1 == 0),')
s=s.replace('    if flags != 0 {\n        let at = off::FPSR as usize;', '''    add_flags(st, flags);
    true
}

fn add_flags(st: &mut [u8], flags: u32) {
    if flags != 0 {
        let at = off::FPSR as usize;''').replace('    true\n}\n\n// The QuartzCore mask path','''}

// Scalar comparisons and signed truncation in the QuartzCore mask
// loop return NZCV or a GPR. Normal FP mode only. Every finite half
// fits in i32 and widens exactly, including both signed zeros.
fn half_scalar(st: &mut [u8], op: FpInsn) -> Option<u64> {
    use vetro_cpu::simd::fp::{IXC, Rounding};
    let finite = |rn: u8| {
        let i = off::V as usize + 16 * rn as usize;
        let h = u16::from_le_bytes([st[i], st[i + 1]]);
        (h & 0x7c00 != 0x7c00).then(|| expand16(h))
    };
    match op {
        FpInsn::Cmp { ty: 3, rn, rm, zero, .. } => {
            let a = finite(rn)?;
            let b = if zero { 0.0 } else { finite(rm)? };
            Some(if a == b { 6 } else if a < b { 8 } else { 2 } << 28)
        }
        FpInsn::ToInt {
            ty: 3, sf, unsigned: false, rounding: Rounding::Zero, fbits: 0, rn, rd
        } => {
            let a = finite(rn)?;
            let truncated = a as i32;
            if f64::from(truncated) != a {
                add_flags(st, IXC);
            }
            Some(if rd == 31 { 0 } else if sf { truncated as u64 } else { truncated as u32 as u64 })
        }
        _ => None,
    }
}

// The QuartzCore mask path''')
s=s.replace('''        && ((rd32(st, off::FPCR) == 0 && (half_vector(st, op) || refinement(st, op)))
            || estimate(st, op, rd32(st, off::FPCR)))
    {
        return 0;''','''    {
        let mode = rd32(st, off::FPCR);
        if mode == 0 {
            if half_vector(st, op) || refinement(st, op) {
                return 0;
            }
            if let Some(value) = half_scalar(st, op) {
                return value;
            }
        }
        if estimate(st, op, mode) {
            return 0;
        }''')
s=s.replace('    #[test]\n    fn half_results_and_cumulative', '''    #[test]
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
            cpu.x[3] = next();
            cpu.nzcv = (n & 15) << 28;
            cpu.fpsr = (n & 31) | 0x0800_0000;
            cpu.fpcr = [0,0,0,1 << 19,1 << 22,2 << 22,1 << 24,1 << 25][n as usize % 8];
            // Compare, compare-to-zero, conditional compare/select,
            // signed conversion, min/max, GP inputs and upper lane moves.
            for word in [
                0x1ee720a0, 0x1ee022c8, 0x1ee42300, 0x1ee724a4, 0x1ee54ce0,
                0x1ef8000b, 0x9ef8000b, 0x1ef8001f, 0x1ef07800, 0x1ee568a5,
                0x9e620064, 0x9e780025, 0x9eaf0064, 0x9eae0085,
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
    fn half_results_and_cumulative''')
src.write_text(s)
