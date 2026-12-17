exec(open('chron/stats.py').read().split('code=Path')[0])
p=base/'Vetro/crates/vetro-jit/src/translate.rs'
s=p.read_text()
a=s.index('        self.inline_tlb = false;',s.index('    fn memory_run('))
b=s.index('        self.f.end();',a)
s=s[:a]+'''        self.scalar_run(bb, start, n);
'''+s[b:]
a=s.index('    // Two consecutive Newton refinements')
s=s[:a]+'''    fn scalar_run(&mut self, bb: &Bb, start: usize, n: usize) {
        self.inline_tlb = false;
        for i in start..start + n {
            self.index = i as u64;
            self.pc = bb.pc.wrapping_add(self.index * 4);
            self.word = bb.words[i];
            self.insn(&bb.insns[i]);
        }
        self.inline_tlb = true;
    }

'''+Path('pathentry/index.rs').read_text()+s[a:]
s=s.replace('            let n = self.memory_run(bb, i);','''            let n = self.indexed_run(bb, i);
            if n > 0 {
                covered = i + n;
                continue;
            }
            let n = self.memory_run(bb, i);''')
p.write_text(s)
