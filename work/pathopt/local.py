from pathlib import Path
src=Path('pathopt/start/translate.rs').read_text()
s=src.replace('        bb_index: r.bbs.iter()', '''        block_regs: BlockRegisters::new(r.bbs.len() > 1 && r.bbs.len() <= MAX_ENTRIES),
        bb_index: r.bbs.iter()''').replace('    bb_index: std::collections::HashMap<u64, usize>,','    bb_index: std::collections::HashMap<u64, usize>,\n    block_regs: BlockRegisters,')
s=s.replace('        t.cur = i;\n        t.bb(bb, multi);','''        t.cur = i;
        t.block_regs.begin(i, t.f.depth);
        t.bb(bb, multi);''')
s=s.replace('    let all = t.written;','''    // Save registers confined to a single non-looping block only
    // along the paths that actually touch them. Chained parameters
    // may be newer than their memory slots and always stay in locals.
    let placed = t.block_regs.local & !((1u64 << args) - 1);
    t.written &= !placed;
    t.read &= !placed;
    let all = t.written;''')
s=s.replace('    pro.code.extend_from_slice(&t.f.code);','    t.block_regs.append(&mut pro, &t.f.code, placed);')
s=s.replace('/// Translator of a region.','''/// A multi-entry region can skip most of its blocks. A register used by
/// just one block outside a loop need not travel through the shared entry
/// and exit. Record insertion points while emitting the original locals,
/// then splice in loads and stores when the whole region is known.
struct BlockRegisters {
    enabled: bool,
    block: usize,
    depth: u32,
    touched: [u32; MAX_ENTRIES],
    seen: u32,
    local: u64,
    valid: u32,
    edits: Vec<(usize, u8, bool)>,
}

impl BlockRegisters {
    fn new(enabled: bool) -> Self {
        Self { enabled, block: 0, depth: 0, touched: [0; MAX_ENTRIES], seen: 0, local: 0, valid: 0, edits: Vec::new() }
    }

    fn begin(&mut self, block: usize, depth: u32) {
        self.block = block;
        self.depth = depth;
        self.valid = 0;
    }

    // Called before local.get or after local.set. Only an unconditional
    // read or definition dominates later uses in this block. In particular
    // neither side of a fast/slow memory split dominates the other.
    fn touch(&mut self, f: &Func, reg: u8, write: bool) {
        if !self.enabled { return; }
        let bit = 1u32 << reg;
        if self.touched[self.block] & bit == 0 {
            self.touched[self.block] |= bit;
            if self.seen & bit == 0 {
                self.seen |= bit;
                self.local |= u64::from(bit);
            } else {
                self.local &= !u64::from(bit);
            }
        }
        if self.local & u64::from(bit) != 0 && (write || self.valid & bit == 0) {
            self.edits.push((f.code.len(), reg, write));
            if f.depth == self.depth { self.valid |= bit; }
        }
    }

    fn backedge(&mut self, dest: usize) {
        if self.enabled {
            for &regs in &self.touched[dest..=self.block] { self.local &= !u64::from(regs); }
        }
    }

    fn append(&self, out: &mut Func, body: &[u8], mask: u64) {
        let mut start = 0;
        if mask != 0 {
            for &(pos, reg, write) in &self.edits {
                if mask & (1 << reg) == 0 { continue; }
                out.code.extend_from_slice(&body[start..pos]);
                let r = u32::from(reg);
                out.local_get(L_STATE);
                if write {
                    out.local_get(L_X + r).i64_store(off::X + 8 * r);
                } else {
                    out.i64_load(off::X + 8 * r).local_set(L_X + r);
                }
                start = pos;
            }
        }
        out.code.extend_from_slice(&body[start..]);
    }
}

/// Translator of a region.''')
s=s.replace('            if n > 1 {\n                f.i32_const(j as i32)', '            self.block_regs.backedge(j);\n            if n > 1 {\n                f.i32_const(j as i32)')
s=s.replace('            self.read |= 1 << r;\n            self.f.local_get(L_X + r as u32);','            self.get_xsp(r);')
s=s.replace('        self.read |= 1 << r;\n        self.f.local_get(L_X + r as u32);','        self.read |= 1 << r;\n        self.block_regs.touch(&self.f, r, false);\n        self.f.local_get(L_X + r as u32);')
s=s.replace('            self.mark_written(r as u32);\n            self.f.local_set(L_X + r as u32);','            self.set_xsp(r);')
s=s.replace('        self.f.local_set(L_X + r as u32);\n    }', '        self.f.local_set(L_X + r as u32);\n        self.block_regs.touch(&self.f, r, true);\n    }')
assert s.count('block_regs.')==6
Path('Vetro/crates/vetro-jit/src/translate.rs').write_text(s)
