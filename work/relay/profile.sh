set -eu
umask 077
for i in {1..205};do
 if grep -q 'Median seconds' relay/selective-first.log 2>/dev/null;then break;fi
 sleep 1
done
python3 relay/profile.py
export RUSTUP_TOOLCHAIN=nightly-2026-10-25 CARGO_NET_OFFLINE=true CARGO_BUILD_JOBS=4
export CARGO_PROFILE_RELEASE_LTO=fat CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1 VETRO_JC_ENTRIES=131072
(cd relay/trace/Vetro; sh tools/wasm-threads.sh) >relay/profile-build.log 2>&1 || { tail -14 relay/profile-build.log;exit 1; }
node relay/trace/app/build.mjs ../../../stretch/relaynamed.html
WEBGPU=1 LAYERS=1 CYCLES=2 node relay/profile.mjs relaynamed >relay/named.log 2>&1 || { tail -14 relay/named.log |cut -c1-127;exit 1; }
grep -E 'PROFILE|^clock frame|^home frame|^Median seconds' relay/named.log
