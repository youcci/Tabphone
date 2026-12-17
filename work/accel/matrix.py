from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src/blend.rs')
s=src.read_text().replace('    fn run(\n',Path('accel/matrix.rs').read_text()+'\n    fn run(\n')
s=s.replace('    if let Some(status) = SCRATCH.with','''    if entry==CI_MATRIX {
        SCRATCH.with(|s|s.borrow_mut().matrix(cpu,bus,&regs));
        return;
    }
    if let Some(status) = SCRATCH.with''').replace('    // The result replaces the first 4*pixels bytes. The buffer remains','    // Results replace the input (12 bytes per pixel including status for\n    // a matrix job, four bytes per output word otherwise). The buffer remains')
assert s.count('fn matrix(')==1
src.write_text(s)
