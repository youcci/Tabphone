from pathlib import Path
p=Path('Vetro/crates/vetro-jit/src/translate.rs')
s=Path('milestone/prepair/translate.rs').read_text()
s=s.replace('    /// Code of a base block.\n    fn bb(',Path('milestone/pairs.rs').read_text()+'    /// Code of a base block.\n    fn bb(')
a=s.index('        for (i, insn) in bb.insns.iter().enumerate() {',s.index('    fn bb(&mut self'))
b=s.index('            let k = kind_in',a)
s=s[:a]+'        let mut covered=0;\n'+s[a:b].replace('            self.index','            if i<covered{continue;}\n            self.index')+'''            let n=self.pair_run(bb,i);
            if n>0{
                covered=i+n;
                continue;
            }
'''+s[b:]
assert s.count('fn pair_run(')==1
p.write_text(s)
