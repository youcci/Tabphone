from pathlib import Path
src=Path('cadence2/release/translate.rs').read_text()
a=src.index('    /// Regions: a loop stays in the function')
Path('cadence2/final.rs').write_text(src[:a]+Path('cadence2/tests.rs').read_text()+src[a:])
