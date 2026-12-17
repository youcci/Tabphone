set -eu
export CARGO_NET_OFFLINE=true RUSTUP_TOOLCHAIN=nightly-2026-10-25
node app/check-pixels.mjs > march/pixels.log 2>&1 || { tail -12 march/pixels.log;exit 1; }
tail -5 march/pixels.log
zsh stretch/buildboth.sh guard-release
zsh stretch/regress.sh >march/guard-check.log 2>&1 || { tail -16 march/guard-check.log; exit 1; }
tail -7 march/guard-check.log
