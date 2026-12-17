from pathlib import Path
src=Path('Vetro/crates')
s=Path('rhythm/from.rs').read_text()
s=s.replace('loads/stores of single and paired V registers,','PC-relative literal loads, single and paired V accesses,')
s=s.replace('VecMemInsn::Reg { .. } | VecMemInsn::Pair { .. }','VecMemInsn::Reg { .. } | VecMemInsn::Pair { .. } | VecMemInsn::Literal { .. }',1)
a=s.index('    /// Load/store of the V registers')
b=s.index('            VecMemInsn::Reg { scale, load, addr, rt, rn }',a)
s=s[:a]+'''    /// Scalar SIMD loads clear the high lanes. A Q load commits neither
    /// half until both reads have succeeded, including across page boundaries.
    fn load_v(&mut self, scale: u8, rt: u8) {
        if scale == 4 {
            self.ld_q(t64(4));
            self.f.local_set(t64(3)).local_set(t64(5));
            self.set_v(rt, false, t64(5));
            self.set_v(rt, true, t64(3));
        } else {
            self.ld(t64(4), 1 << scale);
            self.f.local_set(t64(5));
            self.set_v(rt, false, t64(5));
            self.set_v_const(rt, true, 0);
        }
    }

    /// Accesses update registers only after the last successful read.
    fn vec_mem(&mut self, m: VecMemInsn) {
        match m {
            VecMemInsn::Literal { scale, offset, rt } => {
                // Only the effective address is constant. Literal data can
                // be mutable, remapped or inaccessible in this address space.
                let address = self.pc.wrapping_add(offset as u64);
                self.f.i64_const(address as i64).local_set(t64(4));
                self.load_v(scale, rt);
            }
'''+s[b:]
a=s.index('                if scale <= 3 {',s.index('    fn vec_mem'))
b=s.index('                } else {\n                    self.get_v(rt, false);',a)
s=s[:a]+'''                if load {
                    self.load_v(scale, rt);
                } else if scale <= 3 {
                    self.get_v(rt, false);
                    self.f.local_set(t64(7));
                    self.st(t64(4), 1 << scale, t64(7), stop);
'''+s[b:]
s=s.replace('            other => unreachable!("SIMD load/store not translated: {other:?}"),\n','')
(src/'vetro-jit/src/translate.rs').write_text(s)
