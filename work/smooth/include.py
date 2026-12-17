from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src')
p=src/'merge.rs'
p.write_text(p.read_text().replace('const K:','pub(crate) const K:').replace('    distance: f32,','    pub(crate) distance: f32,'))
p=Path('Vetro/crates/vetro-jit/src/sys.rs')
s=Path('lookup/base/sys.rs').read_text().replace('pub const QC_DISTANCE:', 'pub const QC_MERGE: u64 = 0x1845b2e60;\npub const QC_DISTANCE:').replace('            | QC_DISTANCE', '            | QC_MERGE\n            | QC_DISTANCE')
p.write_text(s)
p=src/'blend.rs'
s=Path('lookup/baseline/blend.rs').read_text().replace('QC_RGB_ROW, QC_TINT,','QC_RGB_ROW, QC_MERGE, QC_TINT,').replace('verified: [Vec<u8>; 16]', 'verified: [Vec<u8>; 17]').replace('            QC_DISTANCE =>','            QC_MERGE => (16, 0x150, 0xc3a506a2084d2c97),\n            QC_DISTANCE =>').replace('static DISTANCE_PIXELS:',Path('smooth/table.rs').read_text()+'static DISTANCE_PIXELS:').replace('    fn half_row(',Path('smooth/merge-row.rs').read_text()+'    fn half_row(').replace('    if entry == QC_DISTANCE {','''    if entry == QC_MERGE {
        SCRATCH.with(|s| s.borrow_mut().merge_row(cpu, bus, &regs));
        return;
    }
    if entry == QC_DISTANCE {''').replace('a matrix job, four bytes per output word otherwise','a matrix job, 16 per merge entry, eight per tint, four otherwise')
p.write_text(s)
