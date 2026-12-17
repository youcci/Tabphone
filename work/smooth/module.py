from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src')
shape=src/'shape.rs'
s=shape.read_text()
a=s.index('// Round a bounded')
b=s.index('// The ARM estimate')
(src/'half.rs').write_text(s[a:b].replace('fn half(', 'pub(crate) fn half(').strip()+'\n')
shape.write_text(s[:a]+'use crate::half::half;\n\n'+s[b:])
p=src/'lib.rs'
s=p.read_text().replace('mod shape;','mod half;\n#[cfg(any(test, target_arch = "wasm32"))]\nmod merge;\n#[cfg(any(test, target_arch = "wasm32"))]\nmod shape;')
p.write_text(s)
p=Path('make-source.sh')
p.write_text(p.read_text().replace('src/shape.rs web/node','src/shape.rs crates/vetro-machine/src/half.rs crates/vetro-machine/src/merge.rs web/node'))
