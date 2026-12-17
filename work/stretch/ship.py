from pathlib import Path
src=Path('milestone/verify.sh').read_text().replace('milestone/active-release-', 'stretch/synced-').replace("'Vetro/crates/vetro-jit/src/helper.rs',","'Vetro/crates/vetro-jit/src/helper.rs','Vetro/crates/vetro-jit/src/driver.rs','Vetro/crates/vetro-jit/src/translate/fp.rs','Vetro/crates/vetro-jit/src/translate/vec.rs','Vetro/crates/vetro-jit-native/tests/sys_parity.rs','Vetro/crates/vetro-jit-native/tests/parity.rs',")
Path('stretch/verify.sh').write_text(src)
src=Path('milestone/release.sh').read_text().replace('milestone/active-release-', 'stretch/synced-').replace('zsh milestone/verify.sh','zsh stretch/verify.sh').replace('cmp perf/active-release.html Tabphone.html', '''cmp stretch/synced.html Tabphone.html
if grep -q MEASURE_RESULTS README.md;then exit 1;fi
for name in gate coverage; do
  grep -q 'SwapEnd frames' "stretch/synced-$name.log"
  if grep -Eq 'AssertionError|TimeoutError|Error:' "stretch/synced-$name.log";then exit 1;fi
done''')
src=src.replace('crates/vetro-jit/src/{sys,helper,state,translate}.rs','crates/vetro-jit/src/{sys,helper,state,driver,translate,translate/vec,translate/fp}.rs crates/vetro-jit-native/tests/{parity,sys_parity}.rs')
Path('stretch/ship.sh').write_text(src)
