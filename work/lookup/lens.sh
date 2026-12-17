set -eu
umask 077
for i in {1..120};do
 if grep -q 'Median seconds' lookup/stacklink-first.log 2>/dev/null;then break;fi
 sleep 1
done
python3 lookup/lens.py
export RUSTUP_TOOLCHAIN=nightly-2026-10-25 CARGO_NET_OFFLINE=true CARGO_BUILD_JOBS=4
export CARGO_PROFILE_RELEASE_LTO=fat CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1 VETRO_JC_ENTRIES=131072
(cd relay/trace/Vetro; sh tools/wasm-threads.sh) >lookup/lens-build.log 2>&1 || { tail -14 lookup/lens-build.log;exit 1; }
node relay/trace/app/build.mjs ../../../stretch/lookuplens.html
WEBGPU=1 LAYERS=1 CYCLES=2 node curve/sample.mjs lookuplens >lookup/lens.log 2>&1 || { tail -12 lookup/lens.log|cut -c1-144;exit 1; }
python3 lookup/lens-report.py|head -11
