from pathlib import Path
for name in ['render','compute']:
    p=Path(f'app/metal-{name}.mjs')
    s=p.read_text().replace("import {residency} from './metal-wire.mjs';\n", '').replace("import {check,","import {check,residency,")
    p.write_text(s)
for p in [Path('README.md'),Path('vgpu/performance.md')]:
    s=p.read_text().replace('It copies six distinct 8 × 8 cube faces to an array and compares all 1,536 bytes inside iOS.', '''It copies six distinct 8 × 8 cube faces to an array and compares all 1,536 bytes inside iOS. It declares heap residency, clears the 4 × 4 mip as a render target and reads it and the preceding level back to check that only the target changed.''')
    p.write_text(s)
p=Path('app/check-guest-metal.mjs')
s=p.read_text().replace("'Metal: R8 mip tails verified',","'Metal: mip render target and residency verified','Metal: R8 mip tails verified',")
p.write_text(s)
