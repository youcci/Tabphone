#!/bin/zsh
set -eu
dest="$PWD/release/Tabphone"
mkdir -p "$dest/app" "$dest/Vetro/web/node" "$dest/Vetro/web/app" "$dest/Vetro/tests"
mkdir -p "$dest/metal-bridge/src"
cp metal-bridge/Cargo.{lock,toml} metal-bridge/NOTICE.md metal-bridge/LICENSE-* "$dest/metal-bridge/"
cp metal-bridge/src/*.rs "$dest/metal-bridge/src/"
mkdir -p "$dest/virtual-metal"
cp -R virtual-metal/{vendor,COPYING,NOTICE.md,link.c,probe.m,device.igdv,build-guest.sh} "$dest/virtual-metal/"
cp -R app/. "$dest/app"
cp 'Open Tabphone.command' package*.json "$dest/"
cp Vetro/{LICENSE,NOTICE,rustfmt.toml,Cargo.toml,Cargo.lock,README.md} "$dest/Vetro/"
cp Vetro/LICENSE "$dest/"
cp -R Vetro/crates "$dest/Vetro/"
cp -R Vetro/tests/{isa,diff,linux,boot} "$dest/Vetro/tests/"
cp Vetro/web/node/{vetro,jit-engine,blend,page-disk,lazy,core-worker,prebuilt,persist,android,disk}.mjs "$dest/Vetro/web/node/"
cp -R Vetro/web/app/profiles "$dest/Vetro/web/app/"
mkdir -p "$dest/Vetro/tools"
cp Vetro/tools/wasm-threads.sh "$dest/Vetro/tools/"
cp Vetro/rust-toolchain.toml "$dest/Vetro/"
mkdir -p "$dest/Vetro/docs"
cp -R Vetro/docs/specs "$dest/Vetro/docs/"
git -C Vetro diff > "$dest/changes.patch"
for src in crates/vetro-machine/src/material.rs crates/vetro-machine/src/backdrop.rs crates/vetro-wasm/src/page_disk.rs crates/vetro-machine/src/panel.rs crates/vetro-machine/src/panel_motion.rs crates/vetro-machine/src/carryseed.rs crates/vetro-machine/src/blend.rs crates/vetro-machine/src/tint.rs crates/vetro-machine/src/shape.rs crates/vetro-machine/src/half.rs crates/vetro-machine/src/merge.rs crates/vetro-machine/src/composite.rs web/node/blend.mjs web/node/page-disk.mjs; do
  git -C Vetro diff --no-index /dev/null "$src" >> "$dest/changes.patch" || [[ $? == 1 ]]
done
cp build.sh "$dest/"
if [[ -f README.md ]]; then cp README.md "$dest/"; fi
