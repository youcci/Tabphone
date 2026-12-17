# Tabphone | Coding agent handoff

## Goal sentence

Make Tabphone run unmodified iOS apps in a normal desktop browser with faithful Apple rendering and interaction speeds as close to a real iPhone as measurements allow, keeping ARM64 execution in WebAssembly, graphics in WebGPU, and only optional outbound networking on a private relay.

## Assignment

Continue the existing project. Read the local instructions, inspect the implementation and run the current release. Then implement, measure and verify improvements. Start with **reliable startup and the latency of a real Home Screen gesture**. Use Maps and an installed app to check that the gains transfer to normal use. Leave a working build, reproducible tests, an evidence-based compatibility matrix and a short list of the highest-value remaining problems. Do not stop at an architecture proposal.

Treat speed, visual accuracy and app functionality as separate results. A device-level claim needs a matched reference. A successful launch, a functioning network connection or a passing shader test proves only that particular step.

## Start here

Use the root of the Tabphone Git checkout as the workspace. All paths below are relative to that root unless stated otherwise. A fresh clone needs the source preparation steps before running the lab commands. The packaged Maps build can run directly with Node and your prepared disks.

| What | Where to look |
| --- | --- |
| Working source and lab | `work/unkernel-lab/`, its `README.md`, `relay/README.md` and `relay/build.mjs` |
| Control release | `outputs/Tabphone-Maps/`, `outputs/Tabphone-Maps.zip` and `outputs/Tabphone-Maps-source.zip` |
| Visual references | `outputs/Apple-Maps.png`, `outputs/Apple-Maps-Zoom.png`, `outputs/MapKit-moschee.png` |
| CPU and boot | `work/unkernel-lab/kw-rebuild.sh`, `kw-fold.py`, `kw-reasons.py`, `build-ikernel.sh`, `worker.mjs`, `session.mjs` |
| Browser graphics | `work/app/metal-{commands,pipeline,render,compute,display,maps,view}.mjs`, `virtual-metal.mjs`, `quartz-library.mjs` |
| Compiler and guest driver | `work/metal-bridge/src/{lib,vector}.rs`, `work/virtual-metal/vendor/reims/guest/bundle/src/RgfxIOSurface.mm` |
| Historical evidence | `outputs/Tabphone-browser-preview.md` sections on SpringBoard, interpreter samples and new CPU trials, `outputs/Tabphone-carryseed-055.md`, `outputs/Tabphone-jit-state-reasons.json`, `outputs/Tabphone-remap-launches.json` |
| Local development traces, if present | `work/unkernel-lab/tmp/map-webgpu-17/{j,k,mos2}/run.log`. These are instrumented intermediate builds. Keep them private. |

Use the **Maps release** as the control. Its packaged configuration uses Carryseed 0.3.1, the Wasmdroid unkernel/kwemu `fold` engine, 16 workers, 3,840 MiB guest memory, a 262,144 JIT budget, normal guest time, a 60 Hz display request, 1170 × 2532 pixels, WebGPU and startup recovery. Verify those values in the builder and running guest. The standalone Vetro page, the lab launcher and earlier static sites differ. The older Carryseed 0.5.5 trial did not establish an overall speedup. Evaluate future upgrades in isolated comparisons.

The current site builder resets inherited `LAB_*` variables. Check actual binary hashes and effective settings. For a candidate, add an explicit development build option or a separate build recipe so an experiment cannot silently ship the control CPU. Keep the known-good release untouched. Edit durable sources and build scripts, including the patches that produce the CPU. Regenerate workers and temporary source trees from those inputs.

## Preserve the architecture

- The browser runs the guest, app installation, ARM64 translation, rendering and compositing. Preserve the real SpringBoard, UIKit, QuartzCore glass, Maps and embedded MapKit. No streamed VM, remote GPU, browser extension, native runtime helper on a visitor's computer, replacement UI, prerecorded frames or artificial clock changes.
- Keep the prepared `work/inputs/rootfs.img` and `work/inputs/data.img` read-only. The test guest is build 24B156. Keep writes in private overlays and verify original files remain unchanged. Preserve normal installation of trusted, unencrypted ARM64 IPAs. Avoid app-specific patches, endpoint rewrites, fake service responses or relaxed certificate checks.
- Networking stays off by default. Preserve the user-approved private outbound TCP/UDP relay, guest TLS, destination restrictions and origin checks. The current development host needs Node.js. The visitor goal is a hosted website with no local software install. Keep any future hosted relay private and authenticated. Do not publish this development service.
- Do not bundle Apple system files, extracted shader libraries, user IPAs, disk overlays, credentials, raw traces or private relay URLs. Use test data. Keep real location, camera, microphone and account access off unless specifically requested. Follow the workspace instructions for shell commands.

## Reproduce the control

On the prepared Mac use Node 24, hardware-accelerated desktop Chromium, WebGPU, WebAssembly JSPI, shared memory and cross-origin isolation. Use the existing prepared artifacts first. From the workspace root run the following in a fresh shell.

```sh
cd work/unkernel-lab
mkdir -p tmp
run_dir="$(mktemp -d tmp/parity.XXXXXX)"
node relay/build.mjs "$run_dir/control"
diff -qr ../../outputs/Tabphone-Maps "$run_dir/control"
node --test test.mjs check-ipa.mjs check-public-data.mjs relay/check.mjs ../app/metal-tests.mjs
python3 -B check-ipa.py
(cd ../metal-bridge && cargo test --locked --offline --lib)
node ../app/check-maps.mjs ../inputs/data.img "$run_dir/control/browser/compiler"
node relay/check-browser.mjs "$run_dir/control" --boot --online
node "$run_dir/control/start.cjs"
```

The last command stays running and prints a fresh loopback URL. Use a second shell for automation. The online smoke test sends an HTTP HEAD request to example.com and a DNS query to 1.1.1.1. Omit `--online` for offline-only checks. The boot smoke test checks the display service and 18 glass readbacks. **It does not verify Home, app launch, or Maps.** A fresh export using the prepared artifacts matched all 17 control files byte for byte at handoff.

For a clean source checkout follow the parent build guide and `work/unkernel-lab/README.md` preparation steps. Rebuild only affected components during development. From the lab, the stock CPU recipe is `KW_FOLD=1 bash kw-rebuild.sh`. The current guest recipe is `LAB_GUEST_VERSION=0.3.1 LAB_FAST=1 LAB_FOREGROUND=1 LAB_SCALAR=1 bash build-ikernel.sh`. Use `bash ../virtual-metal/build-guest.sh` after driver changes. For the Metal compiler use the following command.

```sh
(cd ../metal-bridge && cargo +nightly-2026-10-25 build --locked --release -Zbuild-std=std,panic_abort --target wasm32-unknown-unknown)
```

## First engineering milestone

1. **Build a repeatable full-system test of the actual release.** Reuse Playwright, `check-ui.mjs`, `grid-check.mjs`, `../app/metal-home-check.mjs`, `report-motion.mjs`, `report-timeline.mjs` and the private server in `relay/host.mjs`. Adapt the harness if the visitor UI differs. Keep a fast, offline interaction suite and a separate online Maps and IPA suite. Validate results from the rendered screen and guest state. Keep every failure, recovery and timeout in the report.
2. **Measure startup and reliability.** Time Start to first presentation, unlock-ready Lock Screen, Home icons, wallpaper, and first successful interaction separately. Log each retry and total time from the original click. Investigate stalls before the first presentation, lost wakeups, completion ordering, blank wallpaper, guest process exits and device loss. Earlier runs sometimes stalled near 500 Metal packets with zero presentations. Recent traces contain a `chronod` breakpoint. Confirm each symptom on this build before treating it as causal. Use the README's single-start and boot-wait diagnostics with recovery off in a separate run. Keep production recovery intact.
3. **Measure interaction latency.** Open Clock, tap Stopwatch, return Home, repeat warm launches, launch Settings, open and dismiss Control Center, then perform a continuous Home page drag in both directions. Reuse the central eight seconds of the nine-second drag. Track input to first correct visual response, input to usable target screen, distinct changed frames, frame intervals, longest visible stall and displacement following the pointer. Reject identical frames and updates left over from the previous animation. Report the requested refresh rate, submitted frames and distinct visible changes separately.
4. **Locate the expensive work.** Correlate input timestamps with guest task scheduling, execution in the interpreter and JIT, translation and cache misses, IPC and futex waits, disk faults, GPU encoding, queue waits, IOSurface transfer bytes and final presentation. Separate end-to-end wall time from CPU time summed across workers. Profile SpringBoard's main thread, backboardd, the launched app, icon services and other relevant workers. Use the README sections on scheduling, interpreter samples and startup. Run `report-schedule.mjs`, `report-reasons.mjs`, `report-leaders.mjs` and `report-boot-waits.mjs` on their matching captures. Disable intrusive sampling during timed comparisons.
5. **Implement and test the strongest candidate.** If the control cannot reliably reach Home, fix that first. Otherwise start with the largest measured contributor to gesture or launch latency. Keep each experiment switchable, isolate one variable and compare it to the same control. If a candidate loses, keep the findings and try the next supported hypothesis. Ship only a measured improvement that preserves correctness.

### Why start with ARM64 execution

An older 16-worker control reached Home with wallpaper in 96.42 seconds, Clock in 5.52 seconds and Settings in 8.11 seconds. Median Clock reopen was 1.51 seconds, Home return 1.47 seconds, and the drag showed 36 changes in eight seconds with a 1.23-second longest pause. These are historical examples. Measure the Maps release again.

A separate scheduler trace had SpringBoard scheduled for 7.918 of eight drag seconds and runnable but waiting for only six milliseconds. Another profile found 546 of 774 sampled main-thread observations in the interpreter during a drag. Of those, 540 were accumulating compilation credit. Cold Clock launch also included about 2.94 seconds asleep on the SpringBoard leader. Determine which service it awaited. These samples describe individual runs and cannot predict a speedup.

- If short, infrequently executed UIKit and QuartzCore blocks still dominate, measure the cost per interpreted instruction and the distribution of execution counts before eviction or migration. Prototype a low-cost first tier or faster decoded execution for common instruction sequences, then keep the optimizing tier for genuinely hot regions. Compare compilation cost, generated bytes, memory use, reuse and total time saved. Consider guarded direct block linking or sharing compilation decisions only when the data support them.
- Preserve execute permissions, remapping and self-modifying code invalidation, address-space isolation, ARM64 flags, FP/SIMD behavior, atomics, memory ordering, faults, interrupts and scheduling. Test differential execution against the existing interpreter, including randomized programs, page boundaries and multicore invalidations. Use `check-interpreter.mjs` and `report-interpreter.mjs` in both orders. Verify checksums and retired instruction counts.
- Earlier global threshold reductions, extra workers, wider compilation, remap reuse and cache overflow experiments gave mixed whole-system results. Do not repeat them without a new hypothesis. If cold launch is dominated by waits, follow the dependency into the responsible daemon, loader, icon work or storage path.

## Rendering and compatibility work

Prioritize by failures seen in normal use. Keep a matrix with columns for scenario, expected result, observed result, build, evidence, status and next action. Use verified, partial, failing, untested and external dependency as distinct statuses.

For visual comparisons, match the reference device's OS build, logical size, display scale, accessibility settings, appearance and app state where possible. Capture stills and transitions in light and dark modes. Mask time, network content and other variable regions. Check alignment, clipping, text edges, color, alpha, blur, reflections and movement of the backdrop beneath glass. Use the existing screenshots to catch regressions. Reserve pixel-parity claims for comparisons against a real reference.

| Area | Work to verify or implement |
| --- | --- |
| Metal and Liquid Glass | Exercise live glass over changing content, text, translucent sheets, keyboards, prompts and transitions in several apps. Record rejected functions, kernel names, formats, pipeline constants, fallback use and affected pixels. Extend shared AIR-to-WGSL translation, resource binding, texture views, synchronization, blending, clipping, color handling and compute support as evidence demands. Add tiny WebGPU readbacks and real-screen regressions. |
| Maps and MapKit | Enable internet before Start. Decline notifications and location. Verify the small permission preview, land, labels, roads, icons and markers. Drag, repeatedly zoom into streets, search, open a place, leave and reopen. Check both Maps and the directory in the original local moschee.io test IPA if available. The final Line pipeline passed replay, while the deeper live run first encountered it before the patch. Verify the final package there. Check patterned-road intersections, which use fixed blending. Treat satellite, 3D, routing and GPS as unverified. |
| Current graphics leads | The permission sheet exposed rejected Core Image kernels including `ci_maskedVariableBlur_affine`, `ci_betterDown2` and `ci_premul_srgb_to_linear_unpremul`. Establish their visual and timing impact. Preserve the per-process IOSurface update after GPU writeback, the full-size display filter, atlas copies and multisample reads. If transfers dominate, reduce redundant copies using validated surface identity, generations, fences and CPU-read synchronization. Measure bytes saved and check for stale, torn or cross-process images. |
| App and OS behavior | Test launch, suspend, resume, return, process recovery, memory pressure, installation receipts and actual responsiveness. Expand to Safari/WebKit, scrolling, text input, paste, multi-touch, file import/export, audio/video, permissions and app storage. Trace missing Darwin syscalls, Mach/XPC services, frameworks, entitlements and lifecycle behavior from reproducible failures. Test defaults and failure paths before declaring anything unsupported. |
| Storage and device features | Current installations are session-scoped. Design opt-in, versioned local overlays with quotas, reset and recovery before promising persistence. Distinguish restored checkpoints from cold boots. Explore permission-controlled browser adapters for location, camera, mic and sensors. Keep absent hardware and denied permissions truthful. |
| Networking and service limits | Test HTTPS, DNS, HTTP/2, app WebSockets, UDP, reconnect and resume. Record current relay limits around IPv6-only destinations, half-closes, inbound traffic and local discovery. Genuine device identity, Apple provisioning, push, protected content, cellular and hardware-backed services may need external support. Report limits honestly and avoid bypasses. |
| Distribution | Preserve a normal browser experience. Test Apple silicon and an actual x86-64 Windows or Linux machine when available, including a GPU without hardware ASTC. Test WebGPU loss, low memory and interrupted starts. Rosetta results do not establish PC performance. Keep the relay separately deployable and document the remaining hosting and authentication work. |

## Measuring success and shipping

- Time one active guest at a time. Pin browser version, host power conditions, disk pair, display resolution, graphics features, network mode, guest clock and CPU configuration. Use fresh sessions, alternate control and candidate order and record all attempts. Aim for at least three paired cold starts and ten repetitions per warm action. Report medians and ranges with sample counts. Use p95 only with adequate samples. Separate network waits and instrumented runs.
- Proposed first targets are **10% lower median time to the correct Home frame** or **20% more distinct drag updates with shorter stalls**, with no material loss in startup reliability, rendering accuracy, launch speed or memory stability. Report actual results even if neither threshold is reached. A reproducible fix for a boot or rendering failure also has independent value.
- Longer-term targets are input feedback within 100 ms, warm launches and Home transitions under 500 ms, and sustained 30 then 60 distinct frames per second during motion. Report the fraction of frame intervals within 33.3 and 16.7 ms. Measure matching actions on a physical iPhone when available and state how the clocks and visual endpoints differ. Without a physical reference, report absolute timings and improvement over the browser control. Do not invent a percentage of native performance.
- Repeat the release checks, a longer interaction loop, online Maps and a trusted IPA. Confirm the new site actually serves the candidate CPU, guest kit and compiler. Save the build and corresponding source in new versioned output paths. Include a small sanitized results table or JSON, exact reproduction commands, screenshots and known regressions. Keep diagnostic-only code and private material out of distributable artifacts.
- Close only your own test sessions. Leave the verified candidate available via a fresh private loopback URL for the user to try. If the candidate regresses, keep the stable build as the default. Finish with the measured bottleneck, what changed, what passed, what remains unverified and the next experiment most likely to improve the user experience.
