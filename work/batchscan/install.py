from pathlib import Path
import sys
if 'main' not in sys.argv:
 exec(Path('chron/stats.py').read_text().split('code=Path')[0])
else:
 base=Path()
s=Path('chron/release/translate.rs').read_text().replace('    /// Code of a base block.',Path('batchscan/scan.rs').read_text()+'    /// Code of a base block.').replace('        let mut covered = 0;','''        if multi && steps == 7 {
            self.sample_run(bb);
        }
        let mut covered = 0;''')
(base/'Vetro/crates/vetro-jit/src/translate.rs').write_text(s)
