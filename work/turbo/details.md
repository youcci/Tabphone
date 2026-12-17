### Browser performance with Experimental Metal

These runs used the original 1170 × 2532 display, four ARM64 workers, hardware WebGPU and new private overlays on build 24B156. They started with the three Carryseed files and no saved session. Only the initial page came from the local launcher. The Linux guest, ARM64 emulation, shader translation and rendering ran in the browser.

The timed build has SHA-256 `425faa7ca2e58c434d1e53cb9222a7284d5b53189e4988fe810568ea836150ef`. The table gives wall time from Start or the individual input to the first matching screen. The test samples the actual canvas approximately every two seconds at boot and every 0.75 seconds during interaction, plus the time needed to capture the screen. App launch requires recognizable app contents. A blank launch view does not qualify. The five-second pauses between actions are excluded.

REPORT

The previous successful build took roughly 11½ minutes to reach Home. Its screenshots were taken manually at different intervals, so they do not establish a precise percentage change for each app. A new run of that build stalled on the Lock Screen after a Metal integer overflow. The queue reader decoded an unwritten sequence field in a wrap marker. The new reader skips the marker before decoding the sequence. A test reproduces the failure with nonzero bytes left over from an older command.

#### Changes in the browser and the guest

- The Metal system boot now sets the multicore clock before the conformance process starts the workers. The first gesture can keep the same workers and their compiled ARM64 code. Revisited disk blocks become the last candidates for eviction, with up to 256 MiB of file data retained on this path.
- The guest relay puts messages of up to 496 bytes in the header sector. It gathers up to 62 independently checked spans per request. Transfers use up to 4 MiB at a time. Page-aligned transfers can use the client's own shared memory directly. Partial pages retain strict byte boundaries.
- The queue reader snapshots each published section once. Completion records are written in groups before advancing the producer. The worker yields when the guest posts a reply. GPU readbacks start together and finish before shared updates or events are acknowledged.
- Bounded caches reuse the compiled stages for the same library, profile and exact constant bytes. A separate cache reuses a WebGPU render pipeline only when the generated shader and render state match. Guest resources, bindings and dynamic variants remain separate. The first run recorded 306 stage hits in 536 lookups, 46 reused pipelines in 260 lookups and 3,203 reads grouped into 446 requests by the time the test tried to close Control Center.

#### Reproduce the timings

Run `./Open Tabphone.command --serve-test` alongside a built page. In a separate terminal in the source directory, run `node app/benchmark-metal.mjs "$url" /path/to/inputs /path/to/captures` with the printed one-shot URL assigned to `url`. Use a new URL and an empty capture directory for each run. The test requires the stock 24B156 icon layout, Playwright Chromium and hardware WebGPU. It checks the presented canvas, background and foreground glass submissions, unchanged input modification times and the absence of further HTTP requests. It stops on rejected GPU submissions or a missing screen.
