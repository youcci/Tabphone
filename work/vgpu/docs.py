from pathlib import Path
insert="""## Virtual Metal device

**Metal test** starts a fresh, disposable guest from the three local Carryseed files. A selected checkpoint stays untouched. Click **Start** in desktop Chrome with hardware WebGPU and look for **Guest Metal verified**. The test uses an iOS command-line program and prints its results in the console. It does not open the Home Screen.

The program calls `MTLCreateSystemDefaultDevice`, creates a queue on `RgfxMetalDevice`, then commits six command buffers. It checks all 4,096 bytes after a copy and fill, draws into an RGBA texture, copies that texture, and draws four times into a shared BGRA IOSurface. It checks the clear color outside the mask, the red and blue input regions, four distinct green values in the locked surface, and the Metal shared-event counter. The browser translates the vertex program `variable_blur_vert_lpf` with QuartzCore's `glass_background_r_lpf`, `glass_background_minimal_lpf`, `glass_background_cr_lpf` and `glass_background_c_lpf`. The inputs are deliberately small test textures and constants supplied by the program. The shaders come from the user's system library.

**System-wide Liquid Glass remains blocked.** With the checkpoint removed, **System boot** offers an opt-in **Experimental Metal** setting. It starts the same device before launchd and disables the usual glass reconstruction and checkpoint saving. On build 24B156 the system opened a Metal queue, submitted work and created a 1170 × 2532 IOSurface. The display service then aborted on the unsupported `fixed_vert_lph_spc` and `fixed_frag_lph_cph` pipeline. This request carries 5 vertex and 60 fragment function constants and declares three color attachment slots. The page stops this failed boot. Leave Experimental Metal off to run the ordinary system or resume a saved session. The screenshots and timings below use that earlier display path.

"""
detail="""### How the virtual device works

1. The Linux VM extracts an open-source arm64e Metal driver, a small Linux relay and an iOS conformance program from a private scratch disk. It installs the driver only in the in-memory overlay. The relay serves the kernel's abstract GPU socket inside the guest. The scratch disk has separate regions for the tools, the mailbox and swap.
2. `app/guest-metal.mjs` and `app/virtual-metal.mjs` implement the Carryseed IGLK request and reply protocol. Each connected client gets an isolated object table and a sparse 256 MiB shared region. The coordinator reads the RGFX v3 submission ring, validates the referenced blocks and writes scheduled, event and completion notifications. The relay stays inside the emulated machine. No native GPU host, remote renderer or server processes commands.
3. `app/metal-commands.mjs` and `app/metal-render.mjs` translate supported buffer and texture transfers, fills, render passes, bindings, viewport, scissor and triangle draws into WebGPU commands. Shared buffer updates are limited to the ranges the commands use. A linear texture uses its guest buffer's pitch and offset. A shared event is published after WebGPU finishes and the written bytes reach the guest.
4. `app/metal-pipeline.mjs` receives the guest's own library uploads. The Rust Wasm compiler checks the supported ABI and emits WGSL with guest texture dimensions and real fragment discard. The virtual device binds the submitted vertex stream, two textures, five constant-buffer ranges and render target. It does not search the final image for glass controls.

The device serializes submissions. It supports a subset of aligned blits and single-target draws, a 64 MiB retained resource budget per client and a 16 MiB buffer limit. It does not implement arbitrary shaders, compute encoders, multiple color targets, general blending, waits on future queue signals or cross-process Metal event export. Some resources are copied through guest memory. No real-time performance claim follows from these small checks.

"""
p=Path('README.md')
s=Path('vgpu/prev/README.md').read_text().replace('## Start on a Mac', '## Start on a Mac')
s=s.replace('**[Liquid Glass]', '**[Virtual Metal](#virtual-metal-device)** supports direct guest command buffers in a hardware WebGPU test. System boot with this experimental device stops at an unsupported compositor pipeline.\n\n**[Liquid Glass]')
s=s.replace('### Local files and privacy',insert+detail+'### Local files and privacy')
s=s.replace('no firmware, iOS binaries or guest disk images','no firmware, Apple system binaries or guest disk images')
s=s.replace('The prepared guest uses a software compositor and exposes no Metal device.', 'In standard mode the prepared guest uses a software compositor and exposes no Metal device.')
s=s.replace('The guest has no Metal device, Internet bridge','The standard guest has no Metal device, Internet bridge')
s=s.replace('This build uses Node 24, npm and', 'Rebuilding the bundled guest tools requires Xcode with the iPhoneOS SDK (tested with 27.3), Python 3, LLVM clang and lld. Set LINUX_CLANG to the LLVM clang executable if it is outside /opt/homebrew/opt/llvm/bin and put ld.lld on PATH. The distributed HTML already contains the guest tools.\n\nThis build uses Node 24, npm and')
s=s.replace('node app/check-metal.mjs /path/to/inputs/data.img','node app/check-metal.mjs /path/to/inputs/data.img\nnode app/check-guest-metal.mjs Tabphone.html /path/to/inputs')
s=s.replace('This package contains no Carryseed or iDroid binaries.', 'See virtual-metal/NOTICE.md and virtual-metal/COPYING for the guest driver, relay, probe and Carryseed compatibility components. The user supplies the runtime kernel and disks.')
p.write_text(s)
s=Path('vgpu/prev/performance.md').read_text()
s=s.replace('## Liquid Glass',insert+'## Liquid Glass on the saved system')
Path('vgpu/performance.md').write_text(s)
p=Path('vgpu/verify.sh')
s=Path('metal/verify.sh').read_text().replace('metal/performance.md','vgpu/performance.md').replace("+[str(s) for s in Path('app')","+[str(s) for s in Path('virtual-metal').rglob('*') if s.is_file() and 'build' not in s.parts]+[str(s) for s in Path('app')")
s=s.replace('node "$stage/Tabphone/app/build.mjs"', '''bash "$stage/Tabphone/virtual-metal/build-guest.sh"
cmp virtual-metal/build/device.tar "$stage/Tabphone/virtual-metal/build/device.tar"
node "$stage/Tabphone/app/build.mjs"''')
p.write_text(s)
