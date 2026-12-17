from pathlib import Path
src=Path('chron/stats.py').read_text().split("a=s.index('    fn aligned_hit")[0]
src=src.replace('exec(code)',"""code=code.replace("Path('Vetro/crates/vetro-jit/src/translate.rs').read_text()", "Path('pathentry/translate.rs').read_text()")
exec(code)""")
exec(src)
assert 'fn indexed_run' in s
s=s.replace('    inc(f,29,1);','').replace('        // Keep the original order and widths, even on a shared page.', '''        inc(&mut self.f,0,bytes as u32);
        // Keep the original order and widths, even on a shared page.''').replace('        self.f.br(1).end();\n        self.scalar_run', '''        self.f.br(1).end();
        inc(&mut self.f,1,bytes as u32);
        self.scalar_run''')
assert 'inc(&mut self.f,0,bytes as u32)' in s and 'inc(&mut self.f,1,bytes as u32)' in s
p.write_text(s)
