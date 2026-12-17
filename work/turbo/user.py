from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src')
p=src/'sys.rs'
s=p.read_text()
a=s.index('    /// Empties TLB group')
b=s.index('    /// After TLBIs by VA',a)
fn=s[a:b].replace('fn flush_group(&mut self, g: usize, writes_only: bool)', 'fn flush_group(&mut self, m: &mut [u8], g: usize, writes_only: bool)').replace('self.cache.', 'self.').replace('        let m = self.engine.memory();\n','')
s=s[:a]+'''    fn flush_group(&mut self, g: usize, writes_only: bool) -> u64 {
        self.cache.flush_group(self.engine.memory(), g, writes_only)
    }

'''+s[b:]
a=s.index('    /// The EL0 software TLB groups')
s=s[:a]+fn+'''    /// Rebind only on a real access. Linux often changes TTBR0 briefly
    /// on a kernel transition. Flushing all the user entries on each
    /// transition wastes translations even when no user data is touched.
    fn bind_tables(&mut self, mem: &mut [u8], el: usize) {
        for (h,key) in [self.lo, self.hi].into_iter().enumerate() {
            let g = el*2+h;
            if self.groups[g].key != Some(key) {
                self.stats.flushed_base += self.flush_group(mem,g,false);
                self.groups[g].key = Some(key);
            }
        }
    }

'''+s[a:]
a=s.index('        let el = cpu.sys.el.min(1) as usize;\n        for h in 0..2')
b=s.index('    /// RAM as seen',a)
s=s[:a]+'''        let el = cpu.sys.el.min(1) as usize;
        let g = el * 2;
        if self.cache.groups[g].key != Some(lo) || self.cache.groups[g+1].key != Some(hi) {
            self.cache.bind_tables(self.engine.memory(), el);
        }
    }

'''+s[b:]
a=s.index('    /// Translation of a data access')
s=s[:a]+'''    /// LDTR/STTR are used by EL1 for long copies. The first slow access
    /// checked EL0 permissions in the current regime. Bring the two user
    /// TLB groups into that regime before filling them and let the rest
    /// of this very dispatch hit the generated Wasm path.
    fn enable_user_access(&mut self, mem: &mut [u8]) {
        if self.el == 1 && self.regs.sctlr & (sctlr::EE | sctlr::E0E) == 0 && !self.cache.utlb_ok() {
            self.cache.bind_tables(mem, 0);
            state::write_u32(mem, self.cache.at, off::UTLB, 1);
        }
    }

'''+s[a:]
s=s.replace('        // Checked with the permissions of EL0: an entry', '''        if unpriv {
            self.enable_user_access(mem);
        }
        // Checked with the permissions of EL0: an entry''')
s=s.replace('        let el = if unpriv { 0 } else { self.el };\n        let w = if unpriv', '''        if unpriv {
            self.enable_user_access(mem);
        }
        let el = if unpriv { 0 } else { self.el };
        let w = if unpriv''')
s=s.replace('let utlb = el == 1 && self.cache.utlb_ok();', 'let utlb = el == 1 && regs.sctlr & (sctlr::EE | sctlr::E0E) == 0 && self.cache.utlb_ok();')
s=s.replace('} else if self.cache.utlb_ok() {','} else if self.cache.utlb_ok() && self.regs.sctlr & (sctlr::EE | sctlr::E0E) == 0 {')
p.write_text(s)
