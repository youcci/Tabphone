from pathlib import Path
import sys
build=sys.argv[1]
checkpoint=sys.argv[2] if len(sys.argv)>2 else 'Interactive'
base=Path('active/base')
for name in ['milestone/release.sh','milestone/confirm.sh','milestone/verify.sh','accel/finalcheck.sh','engine/repeat.sh']:
 p=Path(name)
 s=(base/p.name).read_text().replace('jit-fast',build).replace('checkpoints/Interactive.tps',f'checkpoints/{checkpoint}.tps')
 if p.name=='verify.sh':
  s=s.replace("for rel in [", "for rel in ['Vetro/crates/vetro-cpu/src/simd/fp.rs','Vetro/crates/vetro-cpu/src/sys/step.rs','Vetro/crates/vetro-machine/src/board.rs','Vetro/crates/vetro-machine/src/machine/parallel.rs','Vetro/crates/vetro-jit/src/translate.rs','app/check-arm64.mjs','app/check-display.mjs',")
 if p.name=='finalcheck.sh':
  s=s.replace('DIRECT=1 WEBGPU=1 node app/measure.mjs','LAYERS=1 DIRECT=1 WEBGPU=1 node app/measure.mjs')
 p.write_text(s)
