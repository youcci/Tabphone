from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src')
s=Path('dispatch/base/blend.rs').read_text().replace('QC_DISTANCE, QC_HALF_ROW,','QC_DISTANCE, QC_HALF_ROW, QC_LUMA,',1).replace('verified: [Vec<u8>; 19]','verified: [Vec<u8>; 21]').replace('            QC_MODULATE =>', '''            QC_LUMA => (19, 40, 0x2ccad1152b739f8e),
            LUMA_LEAF => (20, 156, 0x03e795d4d600916c),
            QC_MODULATE =>''')
s=s.replace('static DISTANCE_PIXELS:',Path('dispatch/luma-table.rs').read_text()+'static DISTANCE_PIXELS:')
s=s.replace('    // The guest merges',Path('dispatch/luma-row.rs').read_text()+'    // The guest merges')
s=s.replace('    if entry == QC_MERGE {','''    if entry == QC_LUMA {
        SCRATCH.with(|s| s.borrow_mut().luma_row(cpu, bus, &regs));
        return;
    }
    if entry == QC_MERGE {''')
(src/'blend.rs').write_text(s)
s=Path('dispatch/sys.rs').read_text().replace('pub const QC_MERGE:', 'pub const QC_LUMA: u64 = 0x1845b2c0c;\npub const QC_MERGE:').replace('            | QC_MERGE', '            | QC_LUMA\n            | QC_MERGE')
Path('Vetro/crates/vetro-jit/src/sys.rs').write_text(s)
