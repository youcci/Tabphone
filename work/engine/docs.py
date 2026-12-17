from pathlib import Path
src=Path('engine/base/README.md').read_text()
s=src.replace('Core Image','RenderBox')
s=s.replace('## Execution\n','''The TAB3 checkpoint format stores repeated 4 KiB pages once per disk. A hash locates a candidate, then the writer compares all 4,096 bytes. Restored pages share immutable storage until the first write. A test saved 630,061,608 bytes across the two disk overlays and verified all 305,405 original pages after restoring. A separate Chromium session saved a 1,499,837,582-byte checkpoint after two Clock cycles. It restored successfully, though the next Clock launch took 16.315 s and the return took 20.784 s. The launcher retains the original TAB2 checkpoint by default. Keep the updated HTML for opening TAB3 saves. Downloads still depend on available browser memory and space.

## Execution
''')
s=s.replace('The JIT\'s SIMD helper handles finite half-precision vector multiplication, reciprocal and inverse square root refinement steps, and extrema in default floating-point mode.',"""The JIT's SIMD helper handles selected finite half-precision arithmetic, conversions, reciprocal and inverse square root refinement steps, and extrema in default floating-point mode. The fused multiply-add path checks that the intermediate sum preserves every bit and falls back to the ARM64 interpreter when it cannot guarantee correct rounding.""")
s=s.replace('New checkpoints can carry',"""The threaded browser build uses a 131,072-entry jump cache per core. An index tracks only nonempty groups of branch targets. When an ARM64 TLBI invalidates one address, the MMU checks its direct page slot plus any larger block mappings. The JIT handles invalidations within a single address range without allocating a list. Cores reuse their request queues, acknowledge invalidations after applying them and signal the sleep lock only when a worker might be waiting.

New checkpoints can carry""")
s=s.replace('### RenderBox and ARM64','### Earlier RenderBox and ARM64 tests')
Path('README.md').write_text(s)
