from pathlib import Path
src=Path('Vetro/crates')
s=Path('rhythm/from-sys.rs').read_text().replace('pub const QC_RGB_ROW:', 'pub const QC_TINT: u64 = 0x1845b3760;\npub const QC_RGB_ROW:').replace('            | QC_RGB_ROW','            | QC_TINT\n            | QC_RGB_ROW')
(src/'vetro-jit/src/sys.rs').write_text(s)
s=Path('rhythm/from-blend.rs').read_text().replace('QC_RGB_ROW, RB_MATRIX','QC_RGB_ROW, QC_TINT, RB_MATRIX').replace('verified: [Vec<u8>; 11],','verified: [Vec<u8>; 12],\n    tint: crate::tint::Tint,').replace('            RB_MATRIX =>','            QC_TINT => (11,0x12c,0xa42eb9077e18ad35),\n            RB_MATRIX =>')
s=s.replace('    if entry == RB_MATRIX {','''    if entry==QC_TINT {
        SCRATCH.with(|s|s.borrow_mut().tint_row(cpu,bus,&regs));
        return;
    }
    if entry == RB_MATRIX {''').replace('    fn matrix(\n',Path('rhythm/row.rs').read_text()+'    fn matrix(\n')
(src/'vetro-machine/src/blend.rs').write_text(s)
for file,anchor,line in [('Vetro/crates/vetro-machine/src/lib.rs','pub mod blend;','\n#[cfg(any(test,target_arch="wasm32"))]\nmod tint;'),('make-source.sh','crates/vetro-machine/src/blend.rs',' crates/vetro-machine/src/tint.rs')]:
 p=Path(file);s=p.read_text()
 if 'tint' not in s:p.write_text(s.replace(anchor,anchor+line,1))
