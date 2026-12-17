from pathlib import Path
p=Path('metal/verify.sh')
s=Path('ca/verify.sh').read_text().replace('ca/preferences-', 'metal/settings-').replace('ca/clock-','metal/time-').replace('ca/home-','metal/front-').replace('ca/performance','metal/performance')
s=s.replace("'.ipsw','.log'", "'.ipsw','.log','.metallib','.air','.bc','.wgsl'")
s=s.replace("for rel in [", """for rel in [str(s) for s in Path('metal-bridge').iterdir() if s.is_file()]+['metal-bridge/src/lib.rs',""",1)
s=s.replace('node "$stage/Tabphone/app/build.mjs"', '''(
 cd "$stage/Tabphone/metal-bridge"
 export RUSTUP_TOOLCHAIN=nightly-2026-10-25 CARGO_NET_OFFLINE=true
 cargo build --locked --release -Zbuild-std=std,panic_abort --target wasm32-unknown-unknown
)
cmp "$stage/Tabphone/metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm" metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm
node "$stage/Tabphone/app/build.mjs"''')
p.write_text(s)
p=Path('metal/preview.mjs')
s=Path('ca/preview.mjs').read_text().replace('ca/ready.png','metal/ready.png').replace('return +d.earlyBackdrop===1&&+d.materialShapes>=4;', "return +d.metal>=4&&d.metalState==='ready'&&+d.materialShapes>=4;")
p.write_text(s)
