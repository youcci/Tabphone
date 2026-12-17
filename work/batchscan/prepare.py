from pathlib import Path
import shutil
folder=Path('batchscan/release')
folder.mkdir(exist_ok=True)
for path in ['Vetro/crates/vetro-jit/src/translate.rs','Vetro/crates/vetro-jit-native/tests/sys_parity.rs','app/check-arm64.mjs','app/check-atomics.mjs','Vetro/docs/specs/jit.md','stretch/lines.html']:
 shutil.copy2(path,folder)
for p in Path('Vetro/target/wasm32-unknown-unknown/release').glob('vetro_wasm*.wasm'):shutil.copy2(p,folder)
for file in ['qa.sh','extra.sh','isolated.mjs','wasm.py','ship.sh','verify.sh']:
 s=Path('chron/'+file).read_text().replace('swift','lines').replace('chron/','batchscan/')
 if file=='wasm.py':
  s=s.replace('span.html','swift.html').replace('ahead/release/','chron/release/')
 if file=='ship.sh':
  s=s.replace('python3 batchscan/wasm.py',"""grep -q 'sampling_preserves_flags_overlap_and_faults ... ok' stretch/native.log
grep -q 'fixed-point sampling median' batchscan/arm.log
python3 batchscan/wasm.py""")
 if file=='qa.sh':
  s=s.replace('DRAG_HOME=1 zsh lookup/run.sh lines-standalone','zsh lookup/run.sh lines-first lines-repeat\nDRAG_HOME=1 zsh lookup/run.sh lines-standalone')
 Path('batchscan/'+file).write_text(s)
