set -eu
umask 077
CARGO_NET_OFFLINE=true node app/check-pixels.mjs >cadence2/pixels.log 2>&1 || { tail -12 cadence2/pixels.log;exit 1; }
zsh stretch/regress.sh >cadence2/regress.log 2>&1 || { tail -24 cadence2/regress.log|cut -c1-172;exit 1; }
tail -10 cadence2/regress.log
(cd Vetro; CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=nightly-2026-10-25 cargo test --locked --release -p vetro-machine --test hot_hint) >cadence2/hot.log 2>&1 || { tail -13 cadence2/hot.log;exit 1; }
echo pass >cadence2/regress.pass
