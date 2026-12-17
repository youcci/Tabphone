from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src')
p=src/'lib.rs'
p.write_text(Path('ahead/base/lib.rs').read_text().replace('pub mod files;', '''#[cfg(any(test, target_arch = "wasm32"))]
mod composite;
pub mod files;'''))
p=Path('Vetro/crates/vetro-jit/src/sys.rs')
p.write_text(Path('inner/release/sys.rs').read_text().replace('pub const QC_MERGE:', '''pub const QC_MODULATE: u64 = 0x1845b32f4;
pub const QC_MIX: u64 = 0x1845b3424;
pub const QC_MERGE:''').replace('            | QC_MERGE','            | QC_MODULATE | QC_MIX\n            | QC_MERGE'))
s=Path('inner/release/blend.rs').read_text().replace('QC_MERGE, QC_RGB_AFFINE','QC_MERGE, QC_MIX, QC_MODULATE, QC_RGB_AFFINE').replace('verified: [Vec<u8>; 17]','verified: [Vec<u8>; 19]').replace('            QC_MERGE =>','''            QC_MODULATE => (17, 0x70, 0xdef85112bc7f93d9),
            QC_MIX => (18, 0x60, 0x768592d80032fe8e),
            QC_MERGE =>''').replace('// Compute invariant parts','''static MIXED:AtomicU32=AtomicU32::new(0);
static MODULATED:AtomicU32=AtomicU32::new(0);
#[unsafe(no_mangle)]
pub extern "C" fn vetro_composite_pixels()->u64{
 (u64::from(MODULATED.load(Ordering::Relaxed))<<32) | u64::from(MIXED.load(Ordering::Relaxed))
}
// Compute invariant parts''').replace('    // The guest merges',Path('ahead/span.rs').read_text()+'    // The guest merges').replace('    if entry == QC_MERGE {','''    if matches!(entry,QC_MODULATE|QC_MIX) {
        SCRATCH.with(|s| s.borrow_mut().composite_row(cpu,bus,&regs,entry));
        return;
    }
    if entry == QC_MERGE {''')
(src/'blend.rs').write_text(s)
Path('app/worker.mjs').write_text(Path('ahead/base/worker.mjs').read_text().replace('      const merge=swaps.vetro_merge_pixels();',"""      const composite=swaps.vetro_composite_pixels();
      if(composite)log+='[composite] '+(composite>>32n)+' modulated, '+(composite&0xffffffffn)+' masked pixels in Wasm\\n';
      const merge=swaps.vetro_merge_pixels();"""))
