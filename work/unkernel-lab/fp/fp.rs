// SPDX-License-Identifier: AGPL-3.0-only
// Only used for a guest FP instruction not handled by kwemu. No memory,
// syscalls, emulated Linux, or host machine state is accessed by the decoder.
use vetro_cpu::{
    Cpu, Insn, decode,
    simd::{
        self, FpInsn, SimdInsn,
        fp::{self, Ctx, H},
    },
};

// Fast path for the register operations used by CoreGraphics and RenderBox.
// Keep Vetro's floating-point semantics. Avoid constructing an entire CPU
// and copying all 63 saved registers in both directions for each lane.
fn direct(insn: FpInsn, v: &mut [u128; 32], state: &mut u64, fpcr: u32, fpsr: &mut u32) -> bool {
    let mut ctx = Ctx::new(fpcr);
    match insn {
        FpInsn::Imm { ty: 3, rd, imm } => v[rd as usize] = u128::from(imm),
        FpInsn::Dp2 {
            ty: 3,
            opcode: 2,
            rn,
            rm,
            rd,
        } => {
            let a = v[rn as usize] as u16;
            let b = v[rm as usize] as u16;
            v[rd as usize] = u128::from(fp::add(H, u64::from(a), u64::from(b), &mut ctx));
        }
        FpInsn::Cmp {
            ty: 3,
            rn,
            rm,
            signal,
            zero,
        } => {
            let a = v[rn as usize] as u16;
            let b = if zero { 0 } else { v[rm as usize] as u16 };
            let flags = fp::compare(H, u64::from(a), u64::from(b), signal, &mut ctx);
            *state = (*state & !0xf0000000) | (u64::from(flags) << 28);
        }
        FpInsn::VIndexed {
            half: true,
            scalar: false,
            u: false,
            opcode: 1,
            q,
            rn,
            rd,
            rm,
            index,
            ..
        } => {
            let rhs = (v[rm as usize] >> (index * 16)) as u16;
            let (mut src, mut acc) = (v[rn as usize], v[rd as usize]);
            let mut out = 0u128;
            for lane in 0..(if q { 8 } else { 4 }) {
                let part = fp::mul_add(
                    H,
                    acc as u16 as u64,
                    src as u16 as u64,
                    u64::from(rhs),
                    &mut ctx,
                );
                out |= u128::from(part as u16) << (lane * 16);
                src >>= 16;
                acc >>= 16;
            }
            v[rd as usize] = out;
        }
        _ => return false,
    }
    *fpsr |= ctx.flags;
    true
}

// Entry point for the guest's optional register-only translation. A
// rejected mode or instruction leaves the entire saved frame unchanged.
#[unsafe(no_mangle)]
pub extern "C" fn tabphone_half(
    word: u32,
    vectors: &mut [u128; 32],
    state: &mut u64,
    fpcr: u32,
    fpsr: &mut u32,
) -> bool {
    if fpcr & (0x9f00 | 0x80000 | 3) != 0 {
        return false;
    }
    let Insn::Simd(SimdInsn::Fp(op)) = decode(word) else {
        return false;
    };
    direct(op, vectors, state, fpcr, fpsr)
}

#[unsafe(no_mangle)]
pub extern "C" fn tabphone_fp(
    word: u32,
    regs: &mut [u64; 31],
    vectors: &mut [u128; 32],
    state: &mut u64,
    fpcr: u32,
    fpsr: &mut u32,
) -> bool {
    let Insn::Simd(op @ SimdInsn::Fp(_)) = decode(word) else {
        return false;
    };
    if fpcr & (0x9f00 | 0x80000 | 3) != 0 {
        return false; // FP traps, FZ16 or alternate handling
    }
    if let SimdInsn::Fp(insn) = op {
        if direct(insn, vectors, state, fpcr, fpsr) {
            return true;
        }
    }
    let mut cpu = Cpu {
        x: *regs,
        v: *vectors,
        nzcv: *state as u32 & 0xf0000000,
        fpcr,
        fpsr: *fpsr,
        ..Default::default()
    };
    simd::exec_dp(&mut cpu, op);
    *regs = cpu.x;
    *vectors = cpu.v;
    *fpsr = cpu.fpsr;
    *state = (*state & !0xf0000000) | u64::from(cpu.nzcv);
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn compare_direct_to_reference() {
        // Every 16-bit class, including subnormals, infinities and both NaN
        // encodings. Include destructive aliases and different rounding modes.
        for word in [
            0x1eee1001, 0x1ee12000, 0x1ee02040, 0x1ee02048, 0x1ee12010, 0x0f001023, 0x0f101043,
            0x0f301043, 0x4f301043, 0x0f001000, 0x1ee02880, 0x1ee42880,
        ] {
            let Insn::Simd(op @ SimdInsn::Fp(_)) = decode(word) else {
                panic!("{word:x}")
            };
            for i in 0u64..=65535 {
                let fpcr = ((i as u32 & 3) << 22) | ((i as u32 & 8) << 22);
                let mut v = [u128::MAX; 32];
                for (j, reg) in v[..5].iter_mut().enumerate() {
                    *reg = u128::from(i + j as u64 * 47)
                        .wrapping_mul(0x7e007fff8111f0003555000211110001);
                }
                let mut state = 0x10000040u64;
                let mut fpsr = 0x10;
                let mut cpu = Cpu {
                    v,
                    nzcv: 0x10000000,
                    fpcr,
                    fpsr,
                    ..Default::default()
                };
                simd::exec_dp(&mut cpu, op);
                assert!(
                    tabphone_half(word, &mut v, &mut state, fpcr, &mut fpsr),
                    "{word:x}"
                );
                assert_eq!(v, cpu.v, "{word:x} {i}");
                assert_eq!(state, 0x40 | u64::from(cpu.nzcv));
                assert_eq!(fpsr, cpu.fpsr);
            }
        }
    }
    #[test]
    fn move_compare_and_vector() {
        let mut x = [51; 31];
        let mut v = [0; 32];
        let mut ps = 0xc0000040;
        let mut fpsr = 0x10;
        v[0] = 0x3c00;
        v[1] = !0;
        assert!(tabphone_fp(
            0x1ee11001, &mut x, &mut v, &mut ps, 0, &mut fpsr
        ));
        assert_eq!(v[1], 0x4200);
        assert!(tabphone_fp(
            0x1ee12000, &mut x, &mut v, &mut ps, 0, &mut fpsr
        ));
        assert_eq!(ps, 0x80000040);
        v[1] = 0x3c00_3c00_3c00_3c00_bc00_4000_4000_0000;
        v[2] = 0x4000_0000_0000_0000_0000_0000_0000_0000;
        assert!(tabphone_fp(
            0x4e421420, &mut x, &mut v, &mut ps, 0, &mut fpsr
        ));
        assert_eq!(v[0], 0x4200_3c00_3c00_3c00_bc00_4000_4000_0000);
        assert_eq!(fpsr, 0x10);
        assert_eq!(x, [51; 31]);
    }
    #[test]
    fn reject_other_classes_and_modes_without_writes() {
        let mut x = [31; 31];
        let mut v = [9; 32];
        let mut ps = 0x20000000;
        let mut fpsr = 0;
        for (opcode, mode) in [
            (0, 0),
            (0xd65f03c0, 0),
            (0x1eee1001, 0x80000),
            (0x1eee1001, 0x100),
        ] {
            assert!(!tabphone_fp(
                opcode, &mut x, &mut v, &mut ps, mode, &mut fpsr
            ));
            assert_eq!((x, v, ps, fpsr), ([31; 31], [9; 32], 0x20000000, 0));
            assert!(!tabphone_half(opcode, &mut v, &mut ps, mode, &mut fpsr));
            assert_eq!((v, ps, fpsr), ([9; 32], 0x20000000, 0));
        }
    }
}
