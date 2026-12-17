from pathlib import Path
p=Path('README.md')
s=Path('next/previous.md').read_text()
s=s.replace('4. Use the mouse or touch on the display.', '4. Check the display header for **WebGPU** or **Canvas**. Use the mouse or touch on the display.')
s=s.replace('### Interactive performance','''### WebGPU display

The page starts a hardware WebGPU renderer during boot. A WebGPU label above the screen indicates that the GPU path is active. The renderer uploads the guest’s RGBA bytes directly to one reusable texture. A WGSL fragment shader scales that texture to the display’s pixel density, using four filtered samples for downscaling. Enlarging the view reuses the texture. No CPU readback or continuous repaint loop is needed. The page returns the previous buffer to the worker for reuse after the next frame arrives.

If WebGPU is unavailable, the adapter is a software fallback, initialization fails or the GPU device is lost, Canvas 2D handles presentation. The last received frame remains available so the phone can keep running through a device loss. Pointer coordinates always use the phone’s logical bounds, including in full screen.

[Carryseed’s panel protocol](https://github.com/everettjf/carryseed/blob/8b8d85cc14b2945a4c31f4242dc5f273a97dbe22/kernel/hostlink.h) delivers pixels that the guest has already composed. This WebGPU path accelerates the browser’s display stage. Core Animation and app drawing still run on the emulated ARM64 CPU. The prepared guest has no Metal device. A guest graphics driver and a command transport would be required to move that drawing work to the GPU.

### ARM64 and input performance''')
s=s.replace('A range index restricts code cache scans', '''On a miss, the JIT can now populate both the read and write translations for atomic operations on ordinary shared RAM. It checks access rights, alignment, physical page identity and whether writes have to be tracked. The probe never writes guest data. The actual load and update remain a single Wasm atomic operation. The interpreter retains device, watched-page and fault handling.

The JIT translates privileged reads and writes of the VBAR_EL1, FAR_EL1 and ESR_EL1 exception registers in place. It caches the last address space per privilege level, including both page table bases, and clears those hints on a new translation epoch. It transfers scalar registers directly to the aligned Wasm register area and defers the vector bank until the first SIMD instruction. A range index restricts code cache scans''')
s=s.replace('## Measurements and limitations\n\n','''## Measurements and limitations

### Current build

TIMINGS

The Clock test opens a previously launched app from the compact Home Screen. Each trial starts a fresh Chromium process, restores the same four-core checkpoint and taps the Clock icon. It waits for the readable World Clock frame, waits four seconds, then sends a timed swipe up. The timing ends when a frame matches the target colors. The GPU test also waits for completion of the submitted GPU work. Display scanout is outside the measurement. Earlier experimental builds included one run that stayed on the Home Screen after the tap. Host load, guest services and compilation can change results substantially.

The separate graphics test checks pixels read from Chromium screenshots after downscaling, enlargement, GPU device loss and fallback. It times upload, scaling and completion of 60 synthetic 640 × 1384 RGBA frames after five warmups. GPU_TIMINGS It excludes guest rendering, transport and monitor scanout.

CPU_TIMINGS These isolated loops exercise the changed code paths. They cannot predict the speedup for an iOS application.

### Earlier interactive tests

''')
s=s.replace('There is no Metal acceleration,','The guest has no Metal device,')
s=s.replace('node app/check-browser.mjs Tabphone.html /path/to/inputs','''node app/check-display.mjs
node app/check-arm64.mjs Tabphone.html
node app/check-browser.mjs Tabphone.html /path/to/inputs''')
s=s.replace('To reproduce the interactive benchmark', '''The display check requires a hardware WebGPU adapter. The ARM64 check runs a small loop in the single-core browser engine and validates the exception registers. To verify the threaded atomic path without guest files, run the launcher with `--serve-test` and pass the printed URL to `node app/check-atomics.mjs "$LOOPBACK_URL"`. The test uses a memory page accessed only by LDADD, checks for exactly 262,144 increments and reports the number of instructions run by the JIT. An optional Rust test compares translated exception-register instructions with the reference interpreter. From Vetro, run `RUSTUP_TOOLCHAIN=nightly-2026-10-25 cargo test --locked -p vetro-isa-tests --test system_probe exception_registers_match_the_interpreter`.

To reproduce the interactive benchmark''')
s=s.replace('Set `DRAG=1`','Set `WEBGPU=1` to require the GPU backend. Set `DRAG=1`')
s=s.replace('scalar LSE atomics in the parallel JIT,','WebGPU scaling and presentation, per-core translation hints, in-place register transfer, translated exception register accesses, scalar LSE atomics with checked translation refill in the parallel JIT,')
p.write_text(s)
