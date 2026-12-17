from pathlib import Path
import sys
if 'main' not in sys.argv:
 exec(Path('chron/stats.py').read_text().split('code=Path')[0])
else:
 base=Path()
s=Path('batchscan/release/translate.rs').read_text().replace('    /// Code of a base block.',Path('dispatch/fill.rs').read_text()+'    /// Code of a base block.').replace('        if multi && steps == 7 {','''        if multi && steps == 5 {
            self.fill_run(bb);
        }
        if multi && steps == 7 {''')
(base/'Vetro/crates/vetro-jit/src/translate.rs').write_text(s)
