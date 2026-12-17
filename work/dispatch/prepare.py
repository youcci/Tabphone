from pathlib import Path
import shutil
folder=Path('dispatch/release')
folder.mkdir(exist_ok=True)
for path in ['Vetro/crates/vetro-jit/src/translate.rs','Vetro/crates/vetro-jit/src/sys.rs','Vetro/crates/vetro-jit-native/tests/sys_parity.rs','Vetro/crates/vetro-machine/src/blend.rs','Vetro/crates/vetro-machine/src/composite.rs','app/check-arm64.mjs','app/check-atomics.mjs','Vetro/docs/specs/jit.md','stretch/prism.html']:
 shutil.copy2(path,folder)
for p in Path('Vetro/target/wasm32-unknown-unknown/release').glob('vetro_wasm*.wasm'):shutil.copy2(p,folder)
for file in ['qa.sh','extra.sh','isolated.mjs','wasm.py','ship.sh','verify.sh']:
 s=Path('batchscan/'+file).read_text().replace('lines.html','prism.html').replace('lines-','prism-').replace('screen.mjs lines ','screen.mjs prism ').replace('batchscan/','dispatch/')
 if file=='wasm.py':
  s=s.replace('swift.html','lines.html').replace('chron/release/','batchscan/release/').replace('for k in a)==2','for k in a)==0')
 if file=='ship.sh':
  s=s.replace('ahead/release/sys.rs','dispatch/release/sys.rs').replace('for f in composite half merge shape blend;', 'for f in half merge shape;').replace('python3 dispatch/wasm.py',"""for f in blend composite; do cmp "dispatch/release/$f.rs" "Vetro/crates/vetro-machine/src/$f.rs"; done
grep -q 'vector_fill_preserves_carry_lanes_and_faults ... ok' stretch/native.log
grep -q 'vector fill median' dispatch/arm.log
grep -q 'luma_blend_matches_each_integer_rounding_step ... ok' stretch/all.log
grep -q 'lumaEntries: 65536' dispatch/browser.log
grep -q '65,536 luma and alpha pairs' dispatch/pixels.log
grep -q '15 rejection cases clean' dispatch/row.log
for k in first repeat standalone;do grep -q 'Last worker sample .luma. .* WebGPU table pixels, 0 Wasm table pixels' lookup/prism-$k.log;done
python3 dispatch/wasm.py""")
 if file=='qa.sh':
  s=s.replace('export COMPOSITE=1','export COMPOSITE=1 LUMA=1').replace('WEBGPU=1 MILESTONE=1','test -f dispatch/regress.pass\nWEBGPU=1 MILESTONE=1')
 if file=='verify.sh':
  s=s.replace("for rel in [", "for rel in ['Vetro/crates/vetro-jit/src/sys.rs',")
 Path('dispatch/'+file).write_text(s)
