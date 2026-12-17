from pathlib import Path
w=Path("app/worker.mjs")
s=w.read_text().replace('  jitOptions=saved||cpus===1 ? {threshold:192,batch:24} : {threshold:64,batch:48};', '''  // Keep the full code budget across all cores. A resumed system can
  // otherwise evict UI code in the middle of bringing an app forward.
  jitOptions=cpus===1 ? {threshold:192,batch:24} :
    saved ? {threshold:96,batch:24} : {threshold:64,batch:48};''')
s=s.replace('cpus>1?192:144','cpus>1?288:144').replace('cpus===1?16:5','cpus===1?16:4')
w.write_text(s)
f=Path('app/index.html')
s=f.read_text().replace('Save a checkpoint when you reach Home.', 'For a faster start, open the apps you use, return Home and wait for the icons to settle before saving a checkpoint.')
f.write_text(s)
f=Path('app/ui.js')
s=f.read_text().replace('Running from a private checkpoint. Gestures can take several minutes.', 'Resumed from a private checkpoint. Allow time for iOS to respond before repeating a gesture.')
f.write_text(s)
f=Path('app/checkpoint.mjs')
s=f.read_text().replace("Vetro's compressed stream and the two external disks' dirty 4K pages.","Vetro's compressed stream, two disks’ dirty 4K pages and optional JIT hints.")
f.write_text(s)
f=Path('build.sh')
s=f.read_text().replace('    cargo build --locked', '''    export CARGO_PROFILE_RELEASE_LTO=fat CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1
    export CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS="-C target-feature=+simd128,+bulk-memory"
    cargo build --locked''')
f.write_text(s)
