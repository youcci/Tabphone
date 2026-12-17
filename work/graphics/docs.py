from pathlib import Path
p=Path('README.md')
s=p.read_text()
a=s.index('### WebGPU display')
b=s.index('### ARM64 and input',a)
s=s[:a]+'''### Browser graphics

Use the launcher, desktop Chromium with hardware WebGPU, and a multi-core guest. The initial picture travels over [Carryseed’s panel link](https://github.com/everettjf/carryseed/blob/8b8d85cc14b2945a4c31f4242dc5f273a97dbe22/kernel/hostlink.cpp). **WebGPU · SwapEnd** over the phone means the most recent image came straight from a guest IOSurface. The serial console reports cumulative display and image-operation counts. The two counters cover different work.

| Guest operation | Browser implementation |
| --- | --- |
| IOMobileFramebuffer SwapEnd | After [Carryseed resolves the primary surface](https://github.com/everettjf/carryseed/blob/8b8d85cc14b2945a4c31f4242dc5f273a97dbe22/kernel/iokit.cpp), Wasm snapshots the rows in their native format. WebGPU uploads BGRA8 or RGhA half-float data with the original stride and executes a full-screen render pass. This skips the emulated conversion, frame hashing and virtual TCP image transfer on successful swaps. |
| vImage premultiplied 8-bit source-over, alpha last | A WGSL compute shader combines foreground and background with the guest’s integer rounding and saturation. Small jobs use a Wasm SIMD implementation with a scalar tail. |
| vImage planar 16-bit float to 32-bit float | A second compute shader expands finite half values, preserving signed zero and subnormals. Small jobs use the Wasm conversion. Nonfinite inputs stay with the guest code. |

The browser bridge recognizes specific ARM64 code on the tested Carryseed 0.1.5 and iPhone OS 27.2.1 build 24B156. The JIT leaves four entry points to the interpreter. Wasm checks the instruction fingerprints, current privilege, layout, permissions and mapped RAM before it substitutes an operation. Unknown code or unsupported layouts continue in ARM64. The original guest files stay unchanged. These fingerprints identify versions and provide no security guarantee. Use only trusted inputs.

For image operations, the guest can read the destination immediately. Every GPU call therefore needs a readback. Each CPU worker has a separate bounded shared buffer. The browser uploads packed input and writes the completed GPU result back to that buffer. Wasm commits only the active bytes of each row. Workers use the measured round trip and an estimated CPU cost of 8 ns per pixel to choose a size threshold per operation. They periodically measure it again using an eligible call. A timeout retires that worker’s GPU channel and leaves the input available to Wasm. Thousands of narrow tiles can run faster locally than waiting for thousands of GPU completions.

For display, Wasm keeps the newest complete swap. The browser retains one texture for redraw and uses four filtered taps when downscaling. Output alpha is opaque. If the device is lost, the page redraws the last image via Canvas 2D and reconnects the ordinary panel. Single-core sessions use the panel for images. GPU presentation can still be active there.

This is a small, version-specific graphics translator. The prepared guest uses a software compositor and exposes no Metal device. This build cannot translate general Metal command buffers, arbitrary shaders or complete Core Animation layer trees. SwiftUI, app lifecycle, layout, most drawing and the Linux guest still execute on the emulated CPU.

The bridge is in `Vetro/crates/vetro-machine/src/panel.rs` and `blend.rs`. The worker transport is in `Vetro/web/node/blend.mjs` and `app/swap.mjs`. The WGSL and GPU objects live in `app/blend.mjs` and `app/display.mjs`.

'''+s[b:]
s=s.replace("The canvas consumes Carryseed's raw RGBA frames. The page sends touch and hardware key packets back over the same virtual link.", "The page sends touch and hardware key packets over this virtual link even when direct display swaps are active.")
a=s.index('### Current build')
b=s.index('The Clock test opens',a)
s=s[:a]+'''### Direct graphics measurements

TIMINGS

'''+s[b:]
a=s.index('The separate graphics test')
b=s.index('In a separate threaded',a)
s=s[:a]+'''The browser graphics tests compare GPU results against a reference for 295,696 source-over pixels across two workers and all 63,488 finite half values per worker. They also check odd input lengths, an unavailable or stalled GPU, padded BGRA and half-float images, screen resizing and device loss. A separate local comparison of the Wasm routines covered 1,048,295 pixels across 16 widths, including saturation flags and row tails, and every finite half value.

### Earlier ARM64 measurements

The preceding build used WebGPU for presentation. Across three previous trials, Clock opened in 23.8–25.3 seconds and Home returned in 25.2–29.9 seconds. Background workload varied across sessions.

'''+s[b:]
s=s.replace('The display check requires a hardware WebGPU adapter.', '''The display check requires a hardware WebGPU adapter. For the compute comparison, use a fresh launcher URL and run `node app/check-blend.mjs "$LOOPBACK_URL"`. No guest files are needed for either test.\n\n''')
s=s.replace('Set `WEBGPU=1` to require the GPU backend.', 'Set `WEBGPU=1` to require the GPU backend. Set `DIRECT=1` for the tested multi-core configuration to also require a live surface ID, GPU submissions from both vImage operations and direct swap delivery.')
s=s.replace('WebGPU scaling and presentation,','WebGPU image processing and direct IOSurface presentation,')
p.write_text(s)
