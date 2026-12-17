from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src/sys.rs')
s=src.read_text().replace('pub const VIMAGE_PACK:', 'pub const CI_MATRIX: u64 = 0x1b377f2f0;\npub const VIMAGE_PACK:').replace('            | VIMAGE_PACK','            | CI_MATRIX\n            | VIMAGE_PACK')
src.write_text(s)
src=Path('Vetro/crates/vetro-machine/src/blend.rs')
s=src.read_text().replace('        QC_MASK_AFFINE, QC_MASK_EDGE','        CI_MATRIX, QC_MASK_AFFINE, QC_MASK_EDGE').replace('        VIMAGE_OVER => (0x25c', '        CI_MATRIX => (0xb0,0x7e0d30dfec134295),\n        VIMAGE_OVER => (0x25c')
src.write_text(s)
