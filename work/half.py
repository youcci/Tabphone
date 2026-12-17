from pathlib import Path
p=Path('Vetro/crates/vetro-cpu/src/simd/fpinsn.rs')
s=p.read_text()
a=s.index('pub fn decode(w:')
b=s.index('pub fn decode_vec(w:')
s=s[:a]+s[a:b].replace('ty > 1','ty == 2').replace('ty <= 1','ty != 2')+s[b:]
s=s.replace('pub enum MovKind {','pub enum MovKind {\n    /// FMOV between an H lane and W/X.\n    Half,').replace('(false, 0, 0) => MovKind::W,','(_, 3, 0) => MovKind::Half,\n                    (false, 0, 0) => MovKind::W,').replace('MovKind::W => v as','MovKind::Half => v as u16 as u64,\n                MovKind::W => v as').replace('MovKind::W => x as','MovKind::Half => x as u16 as u128,\n                MovKind::W => x as').replace('half-precision FMOV, FJCVTZS','FJCVTZS')
p.write_text(s)
p=Path('Vetro/crates/vetro-jit/src/translate/fp.rs')
s=p.read_text().replace('            FpInsn::Dp2 { ty, opcode, .. } => {','''            // The optimized paths below assume 32 or 64 bits. Use the
            // existing software FP helpers for half-precision operands.
            FpInsn::Dp2 { ty: 3, .. }
            | FpInsn::Dp3 { ty: 3, .. }
            | FpInsn::Cmp { ty: 3, .. }
            | FpInsn::CondSel { ty: 3, .. }
            | FpInsn::ToInt { ty: 3, .. }
            | FpInsn::FromInt { ty: 3, .. } => false,
            FpInsn::Dp2 { ty, opcode, .. } => {''').replace('vetro_cpu::simd::MovKind::W => (false,','vetro_cpu::simd::MovKind::Half => (false, 0xffff),\n                    vetro_cpu::simd::MovKind::W => (false,').replace('vetro_cpu::simd::MovKind::W => {\n                        self.f.i64_const(0xffff_ffff)', '''vetro_cpu::simd::MovKind::Half | vetro_cpu::simd::MovKind::W => {
                        let mask = if kind == vetro_cpu::simd::MovKind::Half { 0xffff } else { 0xffff_ffff };
                        self.f.i64_const(mask)''')
p.write_text(s)
p=Path('Vetro/crates/vetro-cpu/src/simd/int.rs')
s=p.read_text().replace('if bit(w, 11) {\n        return Insn::Undefined; // o2: FMOV (vector, half precision) requires FP16','if bit(w, 11) && (op || cmode != 15) {\n        return Insn::Undefined;').replace('            (1, false) => {\n                let b = |n: u32| (imm8 >> n) & 1;', '            (1, false) if bit(w, 11) => rep(super::fp::expand_imm(super::fp::H, imm8), 16),\n            (1, false) => {\n                let b = |n: u32| (imm8 >> n) & 1;')
p.write_text(s)
p=Path('Vetro/crates/vetro-cpu/src/sys/id.rs')
p.write_text(p.read_text().replace('Only intended difference:', 'The Wasm iOS build adds FEAT_LSE.').replace(' (QEMU 10.0.13) with a bare-metal program. The Wasm iOS build adds FEAT_LSE.', ' (QEMU 10.0.13) with a bare-metal program. The Wasm iOS build adds FEAT_LSE.'))
p=Path('Vetro/crates/vetro-cpu/src/sys/tests.rs')
p.write_text(p.read_text().replace('0x0001_1120','0x0021_1120'))
