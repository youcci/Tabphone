from pathlib import Path
exec(Path('chron/stats.py').read_text().split("a=s.index('    fn aligned_hit")[0])
s=s.replace('    inc(f,29,1);','').replace('        // The two pages may alias.', '''        inc(&mut self.f,0,8);
        // The two pages may alias.''').replace('        self.jump(bb.pc, 56, false);\n        self.f.end();','''        self.jump(bb.pc, 56, false);
        self.f.end();
        inc(&mut self.f,1,1);''')
assert 'inc(&mut self.f,0,8)' in s and 'inc(&mut self.f,1,1)' in s
p.write_text(s)
