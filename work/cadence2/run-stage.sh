set -eu
umask 077
for tick in {1..100}; do if grep -q '^Median seconds for Clock' cadence2/walk.log;then break;fi;sleep 1;done
grep -q '^Median seconds for Clock' cadence2/walk.log
grep -q 'dense_page_discovery_matches_ordered_reference ... ok' cadence2/test.log
cp cadence2/final.rs smooth/lab/Vetro/crates/vetro-jit/src/translate.rs
(cd smooth/lab/Vetro; export CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=nightly-2026-10-25; cargo test --locked -p vetro-jit --lib page_index) >cadence2/page-tests.log 2>&1 || { tail -22 cadence2/page-tests.log|cut -c1-144;exit 1; }
tail -6 cadence2/page-tests.log
zsh cadence2/promote.sh >cadence2/promote.log 2>&1 || { tail -15 cadence2/promote.log|cut -c1-144;exit 1; }
zsh cadence2/regress.sh
