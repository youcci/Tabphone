set -eu
umask 077
python3 lookup/profile.py
export RUSTUP_TOOLCHAIN=nightly-2026-10-25 CARGO_NET_OFFLINE=true CARGO_BUILD_JOBS=4
export CARGO_PROFILE_RELEASE_LTO=fat CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1 VETRO_JC_ENTRIES=131072
(cd relay/trace/Vetro; sh tools/wasm-threads.sh) >lookup/profile-build.log 2>&1 || { tail -18 lookup/profile-build.log;exit 1; }
sed -e 's@sprint-app@relay/trace/app@g;s@\.\./stretch/relayprobe@../../../stretch/lookupstats@g;s@relay/phase.mjs@lookup/phase.mjs@g;s@vetro_observed(),256@vetro_observed(),128@g' relay/app.py >lookup/app.py
python3 lookup/app.py
