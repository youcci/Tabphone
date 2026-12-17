from pathlib import Path
import shutil
folder=Path('chron/release')
folder.mkdir(exist_ok=True)
for path in ['Vetro/crates/vetro-jit/src/translate.rs','Vetro/crates/vetro-jit-native/tests/sys_parity.rs','app/check-arm64.mjs','app/check-atomics.mjs','Vetro/docs/specs/jit.md','stretch/swift.html']:
 shutil.copy2(path,folder)
for p in Path('Vetro/target/wasm32-unknown-unknown/release').glob('vetro_wasm*.wasm'):shutil.copy2(p,folder)
for file in ['qa.sh','extra.sh','isolated.mjs','wasm.py','ship.sh','verify.sh']:
 s=Path('ahead/'+file).read_text().replace('span.html','swift.html').replace('span-','swift-').replace('screen.mjs span ','screen.mjs swift ')
 if file=='wasm.py':
  s=s.replace('stacklink.html','span.html').replace('ahead/release/','chron/release/').replace('lookup/base/','ahead/release/').replace('for k in a)==0','for k in a)==2')
 elif file=='ship.sh':
  for n in ['inner-display.log','arm.log','pixels.log','browser.log','release/translate.rs','verify.sh','wasm.py']:
   s=s.replace('ahead/'+n,'chron/'+n)
  s=s.replace('smooth/lab/Vetro/crates/vetro-jit-native/tests/sys_parity.rs','chron/release/sys_parity.rs').replace('smooth/lab/app/check-arm64.mjs','chron/release/check-arm64.mjs').replace('python3 chron/wasm.py','''cmp chron/release/check-atomics.mjs app/check-atomics.mjs
cmp chron/release/jit.md Vetro/docs/specs/jit.md
cmp chron/release/swift.html Tabphone.html
grep -q 'sparse_blocks_preserve_registers_and_deferred_carry ... ok' stretch/native.log
grep -q 'conflicting_atomics_preserve_faults_and_monitors ... ok' stretch/native.log
grep -q 'vector link median' chron/arm.log
grep -q 'Threaded conflicting atomics' chron/browser.log
grep -q 'Median seconds for Clock' lookup/swift-standalone.log
python3 chron/wasm.py''')
 else:
  s=s.replace('ahead/','chron/').replace('zsh lookup/run.sh swift-first swift-repeat','DRAG_HOME=1 zsh lookup/run.sh swift-standalone')
 Path('chron/'+file).write_text(s)
