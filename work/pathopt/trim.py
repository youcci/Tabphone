from pathlib import Path
src=Path('pathopt/places.rs').read_text()
s=src.replace('''    edits: Vec<(usize, u8, bool)>,''','''    // One-based indices of the last unconditional store for each register.
    last: [usize; 32],
    barrier: usize,
    edits: Vec<Option<(usize, u8, bool)>>,''').replace('            edits: Vec::new(),','''            last: [0; 32],
            barrier: 0,
            edits: Vec::new(),''').replace('        self.valid = 0;','''        self.valid = 0;
        self.barrier = self.edits.len();''')
s=s.replace('''            self.edits.push((f.code.len(), reg, write));
            if f.depth == self.depth {
                self.valid |= bit;
            }''','''            self.edits.push(Some((f.code.len(), reg, write)));
            if f.depth == self.depth {
                self.valid |= bit;
                if write {
                    // Local reads still see the intermediate value. Only a
                    // possible exit between writes needs it in JitState.
                    let prev = self.last[reg as usize];
                    if prev > self.barrier {
                        self.edits[prev - 1] = None;
                    }
                    self.last[reg as usize] = self.edits.len();
                }
            }''').replace('for &(pos, reg, write) in &self.edits {','for &(pos, reg, write) in self.edits.iter().flatten() {')
s=s.replace('''        let depth = self.f.depth;
        debug_assert!(depth >= 1, "exit outside the shared block");
        self.has_exit = true;
        self.f.br(depth - 1);''','''        self.branch_to_exit();''')
s=s.replace('''        let depth = self.f.depth;
        self.has_exit = true;
        self.f.br(depth - 1);''','''        self.branch_to_exit();''')
s=s.replace('    fn exit_const(&mut self,', '''    fn branch_to_exit(&mut self) {
        debug_assert!(self.f.depth >= 1, "exit outside the shared block");
        self.has_exit = true;
        self.block_regs.barrier = self.block_regs.edits.len();
        self.f.br(self.f.depth - 1);
    }

    fn exit_const(&mut self,''')
assert s.count('self.branch_to_exit();')==3
s=s.replace('        fl: Fl::Unknown,','        fl: Fl::Unknown,\n        flag_writes: FlagWrites::default(),').replace('    fl: Fl,','    fl: Fl,\n    flag_writes: FlagWrites,')
s=s.replace('/// Translator of a region.', '''/// Union of the condition-code fields that can change on any path.
/// Materialized flags, logical tests and arithmetic use different payloads.
#[derive(Default)]
struct FlagWrites {
    packed: bool,
    operands: bool,
    result: bool,
}

/// Translator of a region.''')
s=s.replace('''        self.f.local_set(L_NZCV);''', '''        self.flag_writes.packed = true;
        self.f.local_set(L_NZCV);''')
s=s.replace('''        self.read |= 1 << B_NZCV;
        if self.fl == Fl::Materialized {
            return;
        }
        let f = &mut self.f;
        let known = matches!(self.fl, Fl::Lazy(_));
        if !known {
            f.local_get(L_FK).if_(BLOCK_EMPTY);''','''        if self.fl == Fl::Materialized {
            return;
        }
        let f = &mut self.f;
        let known = matches!(self.fl, Fl::Lazy(_));
        self.flag_writes.packed = true;
        if !known {
            self.read |= 1 << B_NZCV;
            f.local_get(L_FK).if_(BLOCK_EMPTY);''')
s=s.replace('''                self.read |= 1 << B_NZCV;
                let f = &mut self.f;''','''                let f = &mut self.f;''')
s=s.replace('''        self.f.i32_const(k).local_set(L_FK);''','''        self.flag_writes.result = true;
        self.flag_writes.operands |= !matches!(k, FK_LOGIC32 | FK_LOGIC64);
        self.f.i32_const(k).local_set(L_FK);''')
s=s.replace('''            f.local_get(L_STATE).local_get(L_NZCV).i32_store(off::NZCV);
            f.local_get(L_STATE).local_get(L_FK).i32_store(off::FK);
            f.local_get(L_STATE).local_get(L_FA).i64_store(off::FA);
            f.local_get(L_STATE).local_get(L_FB).i64_store(off::FB);
            f.local_get(L_STATE).local_get(L_FR).i64_store(off::FR);''','''            if self.flag_writes.packed {
                f.local_get(L_STATE).local_get(L_NZCV).i32_store(off::NZCV);
            }
            f.local_get(L_STATE).local_get(L_FK).i32_store(off::FK);
            if self.flag_writes.operands {
                f.local_get(L_STATE).local_get(L_FA).i64_store(off::FA);
                f.local_get(L_STATE).local_get(L_FB).i64_store(off::FB);
            }
            if self.flag_writes.result {
                f.local_get(L_STATE).local_get(L_FR).i64_store(off::FR);
            }''')
assert s.count('self.read |= 1 << B_NZCV;')==1
Path('Vetro/crates/vetro-jit/src/translate.rs').write_text(s)
