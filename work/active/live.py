from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src')
s=Path('active/base/translate.rs').read_text()
s=s.replace('        written: 0,\n        pc:', '        written: 0,\n        defined: 0,\n        has_exit: false,\n        pc:')
s=s.replace('    written: u64,\n    /// Address of the current', '''    written: u64,
    /// Incoming values unconditionally overwritten before any read or exit.
    defined: u64,
    /// Includes faults and a stop after a write to watched code.
    has_exit: bool,
    /// Address of the current''')
s=s.replace('    t.flush();','''    // If no path reads incoming flags, a path which exits before
    // setting them can leave the register file alone. FK = -1 exists
    // only in the local, never in the architectural state.
    let flags = 1u64 << B_NZCV;
    let guard_flags = all & flags != 0 && (t.read | t.defined) & flags == 0;
    t.flush(guard_flags);''')
s=s.replace('    let load = t.read | all;','    let load = (t.read | (all & !flags)) & !t.defined;')
s=s.replace('        pro.local_get(L_STATE).i64_load(off::FR).local_set(L_FR);\n    }','''        pro.local_get(L_STATE).i64_load(off::FR).local_set(L_FR);
    } else if guard_flags {
        pro.i32_const(-1).local_set(L_FK);
    }''')
a=s.index('    /// `set_x(r, top)`')
s=s[:a]+'''    /// Only top-level definitions before the first possible exit
    /// dominate all uses and spills. Multi-entry regions start inside
    /// additional labels and always retain their incoming registers.
    fn mark_written(&mut self, r: u32) {
        let bit = 1u64 << r;
        if !self.has_exit && self.f.depth == 1 && self.read & bit == 0 {
            self.defined |= bit;
        }
        self.written |= bit;
    }

'''+s[a:]
s=s.replace('self.written |= 1 << r;', 'self.mark_written(r as u32);')
s=s.replace('self.read |= 1 << B_NZCV;\n        self.written |= 1 << B_NZCV;', 'self.mark_written(B_NZCV);')
s=s.replace('    fn flush(&mut self) {','    fn flush(&mut self, guard_flags: bool) {')
s=s.replace('            f.local_get(L_STATE).local_get(L_NZCV).i32_store(off::NZCV);','''            if guard_flags {
                f.local_get(L_FK).i32_const(-1).op(op::I32_NE).if_(BLOCK_EMPTY);
            }
            f.local_get(L_STATE).local_get(L_NZCV).i32_store(off::NZCV);''')
s=s.replace('            f.local_get(L_STATE).local_get(L_FR).i64_store(off::FR);','''            f.local_get(L_STATE).local_get(L_FR).i64_store(off::FR);
            if guard_flags {
                f.end();
            }''')
assert s.count('self.f.br(depth - 1);')==3
s=s.replace('self.f.br(depth - 1);','self.has_exit = true;\n        self.f.br(depth - 1);')
(src/'translate.rs').write_text(s)
