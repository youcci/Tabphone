from pathlib import Path
for f in ['ship.sh','verify.sh','wasm.py','results.py']:
 s=Path('smooth/'+f).read_text().replace('smooth','inner')
 if f=='ship.sh':
  s=s.replace('inner/inner/','smooth/inner/').replace('inner/verified.log','smooth/verified.log')
  s=s.replace('python3 inner/wasm.py','''grep -q 'nested_branches_preserve_limits_and_faults ... ok' stretch/native.log
grep -q 'nested loops median' inner/arm.log
cmp smooth/lab/Vetro/crates/vetro-jit-native/tests/sys_parity.rs Vetro/crates/vetro-jit-native/tests/sys_parity.rs
cmp smooth/lab/app/check-arm64.mjs app/check-arm64.mjs
python3 inner/wasm.py''')
 if f=='wasm.py':s=s.replace('inner/inner/','smooth/inner/')
 Path('inner/'+f).write_text(s)
