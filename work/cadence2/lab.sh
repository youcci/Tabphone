set -eu
umask 077
for tick in {1..120}; do if grep -q '^dense-repeat$' cadence2/dense.log;then break;fi;sleep 1;done
grep -q '^dense-repeat$' cadence2/dense.log
zsh chron/build.sh discovery
src=smooth/lab/Vetro/crates/vetro-jit/src/translate.rs
cat cadence2/release/translate.rs cadence2/ref.rs cadence2/fuzz.rs >"$src"
(cd smooth/lab/Vetro; export CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=nightly-2026-10-25; cargo test --locked -p vetro-jit --lib dense_page_discovery) >cadence2/test.log 2>&1 || { tail -18 cadence2/test.log|cut -c1-144;exit 1; }
tail -6 cadence2/test.log
