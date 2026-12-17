from pathlib import Path
src=Path('Vetro/crates')
root=src/'vetro-machine/src'
s=Path('curve/old-sys.rs').read_text().replace('pub const QC_HALF_ROW:', 'pub const QC_DISTANCE: u64 = 0x184598ef4;\npub const QC_HALF_ROW:').replace('            | QC_HALF_ROW','            | QC_DISTANCE\n            | QC_HALF_ROW')
(src/'vetro-jit/src/sys.rs').write_text(s)
s=Path('curve/old-blend.rs').read_text().replace('        QC_HALF_ROW,','        QC_DISTANCE, QC_HALF_ROW,').replace('verified: [Vec<u8>; 15],','verified: [Vec<u8>; 16],\n    distance: crate::shape::Cache,').replace('            QC_TINT =>','            QC_DISTANCE => (15, 0x2b0, 0x2e072ef9d0d7b53b),\n            QC_TINT =>')
s=s.replace('static REUSED: AtomicU32', '''static DISTANCE_PIXELS:AtomicU32=AtomicU32::new(0);
static DISTANCE_REUSED:AtomicU32=AtomicU32::new(0);
#[unsafe(no_mangle)]
pub extern "C" fn vetro_distance_pixels()->u64{
    (u64::from(DISTANCE_PIXELS.load(Ordering::Relaxed))<<32) | u64::from(DISTANCE_REUSED.load(Ordering::Relaxed))
}
static REUSED: AtomicU32''')
s=s.replace('    fn half_row(',Path('curve/span.rs').read_text()+'    fn half_row(').replace('    if entry == QC_HALF_ROW {','''    if entry == QC_DISTANCE {
        SCRATCH.with(|s| s.borrow_mut().distance_row(cpu, bus, &regs));
        return;
    }
    if entry == QC_HALF_ROW {''')
(root/'blend.rs').write_text(s)
(root/'lib.rs').write_text(Path('curve/old-lib.rs').read_text().replace('mod tint;', 'mod shape;\n#[cfg(any(test, target_arch = "wasm32"))]\nmod tint;'))
(root/'shape.rs').write_text(Path('curve/shape.rs').read_text())
s=Path('curve/old-worker.mjs').read_text().replace('      lastCounts=c;',"""      const distance=swaps.vetro_distance_pixels();
      if(distance)log+='[corners] '+(distance>>32n)+' Wasm pixels, '+(distance&0xffffffffn)+' reused\\n';
      lastCounts=c;""")
Path('app/worker.mjs').write_text(s)
