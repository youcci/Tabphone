set -eu
umask 077
CARGO_NET_OFFLINE=true node app/check-pixels.mjs >span/pixels.log 2>&1 || { tail -12 span/pixels.log;exit 1; }
zsh stretch/regress.sh >span/regress.log 2>&1 || { tail -24 span/regress.log|cut -c1-172;exit 1; }
tail -10 span/regress.log
(cd Vetro; CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=nightly-2026-10-25 cargo test --locked --release -p vetro-machine --test hot_hint) >span/hot.log 2>&1 || { tail -13 span/hot.log;exit 1; }
echo pass >span/regress.pass
