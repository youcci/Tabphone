from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src/translate.rs')
s=Path('chron/atomic.rs').read_text()
s=s.replace('''        flag_writes: FlagWrites::default(),''','''        flag_writes: FlagWrites::default(),
        read_flag_operands: false,''').replace('    flag_writes: FlagWrites,','''    flag_writes: FlagWrites,
    /// Incoming lazy add/sub operands are needed for more than EQ/NE.
    read_flag_operands: bool,''')
s=s.replace('''        pro.local_get(L_STATE).i64_load(off::FA).local_set(L_FA);
        pro.local_get(L_STATE).i64_load(off::FB).local_set(L_FB);''','''        // An early exit may have to write back untouched operands.
        if t.read_flag_operands || t.flag_writes.operands {
            pro.local_get(L_STATE).i64_load(off::FA).local_set(L_FA);
            pro.local_get(L_STATE).i64_load(off::FB).local_set(L_FB);
        }''')
s=s.replace('''            self.read |= 1 << B_NZCV;
            f.local_get(L_FK)''','''            self.read |= 1 << B_NZCV;
            self.read_flag_operands = true;
            f.local_get(L_FK)''')
s=s.replace('''            self.cond_lazy(k, cond >> 1);
        } else {''','''            self.cond_lazy(k, cond >> 1);
        } else if self.fl == Fl::Unknown && cond >> 1 == 0 {
            // All deferred results already have the instruction's width.
            // Test Z directly across block boundaries without materializing
            // N, C and V. Leave the lazy payload intact for a later reader.
            self.read |= 1 << B_NZCV;
            self.f.local_get(L_FK).if_(ValType::I32 as u8);
            self.f.local_get(L_FR).op(op::I64_EQZ).else_();
            self.cond_nzcv(0);
            self.f.end();
        } else {''')
s=s.replace('''        // SIMD/FP registers in JitState (once per run).
        pro.local_get(L_STATE).call(vsync);''','''        // Most chained entries already have live SIMD/FP registers.
        // Keep the cross-module call on the first-use path.
        pro.local_get(L_STATE).i32_load(off::V_VALID).op(op::I32_EQZ).if_(BLOCK_EMPTY);
        pro.local_get(L_STATE).call(vsync).end();''')
src.write_text(s)
