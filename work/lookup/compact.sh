set -eu
umask 077
python3 lookup/compact.py
f=Vetro/crates/vetro-jit/src/translate.rs
cmp lookup/lookupboth.rs "$f"
trap 'cp lookup/lookupboth.rs "$f"' EXIT
export RUSTUP_TOOLCHAIN=nightly-2026-10-25 CARGO_NET_OFFLINE=true
for tag in base/translate probeu probe64 sel64;do
 sed 's/assert!(per <= 80/eprintln!("per {}",per);assert!(per <= 80/' lookup/$tag.rs > "$f"
 (cd Vetro; cargo test --locked -p vetro-jit --lib codice_compatto -- --nocapture) >lookup/$tag-size.log 2>&1 || grep -q 'per ' lookup/$tag-size.log || { tail -12 lookup/$tag-size.log;exit 1; }
 echo "$tag";grep '^per ' lookup/$tag-size.log
done
