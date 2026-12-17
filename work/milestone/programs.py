from pathlib import Path
src=Path('milestone/sample.py').read_text()
a=src.index('            #[cfg(')
src=src[:a]+Path('milestone/programs.rs').read_text()+src[a:]
src=src.replace('static PROFILE:', 'static VISITED:std::sync::Mutex<std::collections::BTreeSet<u64>>=std::sync::Mutex::new(std::collections::BTreeSet::new());\nstatic PROFILE:')
exec(src)
