<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/logo-light.svg" />
    <img alt="Tabphone v31 — ARM64 iOS user space in a browser tab" src="assets/logo-light.svg" width="620" />
  </picture>

  <p>
    <strong>Run unmodified ARM64 iOS user space inside a desktop Chromium tab.</strong><br />
    16-vCPU WebAssembly ARM64 JIT · Hardware Metal-to-WebGPU Translation · 1.9 s Instant Boot · Optional Local Internet Relay
  </p>

  <p>
    <a href="outputs/Tabphone-v31-report.md"><img src="https://img.shields.io/badge/release-v31-165543?style=flat-square" alt="Release v31" /></a>
    <img src="https://img.shields.io/badge/runtime-WebAssembly%20%2B%20WebGPU%20%2B%20JSPI-1e6b56?style=flat-square" alt="Runtime" />
    <img src="https://img.shields.io/badge/guest-iOS%2026%20(24B156)-2d3a35?style=flat-square" alt="Tested Guest iOS 26 (24B156)" />
    <img src="https://img.shields.io/badge/host-macOS%20%7C%20Linux%20%7C%20Windows-2d3a35?style=flat-square" alt="Host Platforms" />
    <img src="https://img.shields.io/badge/docker-ready-1c648a?style=flat-square" alt="Docker Ready" />
    <a href="#licenses--upstream-credits"><img src="https://img.shields.io/badge/license-AGPL--3.0%20%2F%20GPL--2.0%20%2F%20GPL--3.0-4f635a?style=flat-square" alt="Licenses" /></a>
  </p>

  <p>
    <a href="#screenshots">Screenshots</a> ·
    <a href="#features">Features</a> ·
    <a href="#quick-start">Quick Start</a> ·
    <a href="#docker--self-hosting">Docker</a> ·
    <a href="#architecture">Architecture</a> ·
    <a href="#benchmarks">Benchmarks</a> ·
    <a href="#building-from-source">Build from Source</a> ·
    <a href="#disclaimers--limitations">Disclaimers</a>
  </p>
</div>

---

> [!IMPORTANT]
> **No Apple software is included in this repository or its releases.** Tabphone is an independent, open-source research and engineering project with **no affiliation with, endorsement by, or sponsorship from Apple Inc.** It does **not** distribute iOS firmware, IPSWs, system images (`rootfs.img`, `data.img`), Apple shader libraries, or proprietary apps. You must supply your own locally prepared [Carryseed](https://github.com/everettjf/carryseed) disk images obtained lawfully from software you are authorized to use. See [Disclaimers & Limitations](#disclaimers--limitations) before use.

---

## What is Tabphone?

**Tabphone** boots an unmodified ARM64 iOS user space from your local Carryseed disk images **entirely inside a standard desktop Chromium browser tab** — with no native VM, no hypervisor, no browser extension, and no cloud compute.

- **CPU**: A custom 16-vCPU WebAssembly ARM64 emulator & dynamic JIT compiler (`engine-v31.wasm` + off-vCPU `jit-emitter-v31.wasm`) running SMP Linux and a hardened Darwin/iOS kernel personality (`ikernel-0.3.1-v31`).
- **GPU**: A browser-side Metal-to-WebGPU driver (`virtual-metal` + Rust/Wasm `metal-bridge` AIR → WGSL compiler) rendering real QuartzCore Liquid Glass shaders, VectorKit 2D Apple Maps, and WebCodecs hardware video decode directly on your GPU.
- **Storage & Resume**: Everything runs locally in your browser. Disk images never leave your machine, while Origin Private File System (OPFS) caches shaders, pipelines, JIT code, an optional persistent `data.img` overlay, and compressed checkpoints for **< 2 s Zero-Click Instant Boot**.
- **Networking (Opt-In)**: An optional private WebSocket (Wisp) relay provides outbound TCP + UDP internet access for Safari, Apple Maps, and installed ARM64 `.ipa` apps while blocking private/loopback/LAN ranges.

---

## Screenshots

All screenshots below are unretouched captures from **Tabphone v31** running retail iOS 26 (`24B156`) in headless desktop Chromium ([full 24-image gallery](outputs/Tabphone-v31-screenshots/)).

<table>
  <tr>
    <td align="center" width="25%">
      <img src="outputs/Tabphone-v31-screenshots/v31-01-lock.png" alt="Lock Screen" width="210" /><br />
      <sub><strong>Lock Screen</strong><br />Live QuartzCore clock &amp; glass</sub>
    </td>
    <td align="center" width="25%">
      <img src="outputs/Tabphone-v31-screenshots/v31-02-home.png" alt="Home Screen" width="210" /><br />
      <sub><strong>Home Screen</strong><br />SpringBoard, widgets &amp; dock</sub>
    </td>
    <td align="center" width="25%">
      <img src="outputs/Tabphone-v31-screenshots/v31-06-control-center.png" alt="Control Center Liquid Glass" width="210" /><br />
      <sub><strong>Control Center</strong><br />54–56.4 FPS Liquid Glass</sub>
    </td>
    <td align="center" width="25%">
      <img src="outputs/Tabphone-v31-screenshots/v31-05-settings.png" alt="Settings" width="210" /><br />
      <sub><strong>Settings</strong><br />41.8–44.0 FPS warm scroll</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="25%">
      <img src="outputs/Tabphone-v31-screenshots/v31-09-safari.png" alt="Live Safari" width="210" /><br />
      <sub><strong>Live Safari</strong><br />HTTPS over local Wisp relay</sub>
    </td>
    <td align="center" width="25%">
      <img src="outputs/Tabphone-v31-screenshots/v31-10-maps.png" alt="Apple Maps" width="210" /><br />
      <sub><strong>Apple Maps (VectorKit)</strong><br />2D WebGPU vector tiles</sub>
    </td>
    <td align="center" width="25%">
      <img src="outputs/Tabphone-v31-screenshots/v31-11-maps-zoom.png" alt="Apple Maps 3x Zoom" width="210" /><br />
      <sub><strong>Apple Maps (3× Zoom)</strong><br />Multi-touch / desktop zoom</sub>
    </td>
    <td align="center" width="25%">
      <img src="outputs/Tabphone-v31-screenshots/v31-12-hello-ipa.png" alt="Custom ARM64 IPA" width="210" /><br />
      <sub><strong>Custom ARM64 .ipa</strong><br />Unmodified Hello app install</sub>
    </td>
  </tr>
</table>

<table>
  <tr>
    <td align="center" width="50%">
      <img src="outputs/Tabphone-v31-screenshots/v31-14-perf-hud.png" alt="Desktop UI & Performance HUD" width="100%" /><br />
      <sub><strong>Desktop UI &amp; Live Performance HUD</strong> — Direct RAM zero-copy (93–95%), WebGPU timing, JIT &amp; OPFS caches</sub>
    </td>
    <td align="center" width="50%">
      <img src="outputs/Tabphone-v31-screenshots/v31-15-landscape-bridges.png" alt="Landscape Rotation & Hardware Bridges" width="100%" /><br />
      <sub><strong>Landscape L &amp; Hardware Bridges</strong> — Rotation, Tokyo GPS injection, and UTF-8 bidirectional clipboard</sub>
    </td>
  </tr>
</table>

---

## Features

| Category | Capabilities |
| --- | --- |
| **ARM64 Wasm Engine (`v31`)** | 16 vCPUs & 3,840 MiB guest RAM (`memory32`/`table32`), 4-worker off-vCPU Wasm JIT (`jit-emitter-v31.wasm`), 32-region super-module fusion, TurboFan pre-tier-up, byte-verified iOS 26 preoptimized `objc_msgSend` & retain/release fast paths, in-JIT read/write TLB refills, dead `arm64e` PAC-NOP check folding (`KW_V31_PAC_FOLD`), and branch-gated dead-NZCV `RET` elision. |
| **Guest Darwin Kernel (`ikernel-0.3.1-v31`)** | Runtime Lean daemon overlay (`--lean`, disables 77 background daemons in ephemeral guest RAM without touching `data.img`), lightweight in-kernel Jetsam idle reclamation (`--jetsam`), lock-free header-only Mach IPC fast path, `kevent_id` workloop fix, persona Mach vouchers, zero-copy IOKit `BinParser`, and hardened GPU IPC locking. |
| **Metal → WebGPU Graphics** | Rust/Wasm AIR → WGSL shader compiler (`metal-bridge`), real QuartzCore Liquid Glass SDF/blur shaders, VectorKit 2D Apple Maps, Direct RAM zero-copy buffer uploads (`93–95%`), ASTC + Wasm/compute fallback, WebCodecs hardware H.264/HEVC decode, and verified fallbacks for GPUs lacking `texture-compression-astc`, `shader-f16`, `float32-blendable`, or `>8` storage buffers. |
| **Instant Boot & OPFS Persistence** | Local OPFS shader, pipeline, boot-block, and ABI-safe JIT caches; deduplicated persistent `data.img` overlay (*Keep apps & data across sessions*); 4-worker Wasm-SIMD `lz4.wasm` base/delta snapshots; and **Zero-Click Instant Boot** restoring a live 16-vCPU session in **`1.91 s`** (`0.03 ms` doorbell re-entry). |
| **Desktop & Hardware Bridges** | Direct desktop keyboard & Unicode paste (`Cmd/Ctrl+V`, `Esc` releases focus), bidirectional + auto-sync clipboard, `Portrait` / `Landscape L` / `Landscape R`, multi-touch pinch-zoom (`Option/Alt + scroll` or trackpad/touchscreen) & rotate (`Shift + Option/Alt + scroll`), live simulated GPS presets & custom coordinates, MFi Gamepad support, drag-and-drop `.ipa`/photo/document import, Mic/Camera bridges, and collapsible Performance HUD. |
| **App Installer & Local Relay** | Drag-and-drop or file-picker installation of trusted, unencrypted ARM64 `.ipa` files up to 128 MiB; opt-in outbound IPv4 + IPv6 TCP/UDP Wisp relay with strict SSRF / private-network blocking. |

---

## Requirements

| Requirement | Minimum / Tested |
| --- | --- |
| **Browser** | Recent 64-bit desktop Chromium (Chrome / Edge / Brave / Chromium 137+, tested on Chromium 160) with **hardware WebGPU**, **WebAssembly JSPI**, and **SharedArrayBuffer** (COOP/COEP). No flags or extensions required. |
| **Host OS & Arch** | macOS, Linux, or Windows — **ARM64 or x86_64** — Apple, NVIDIA, AMD, or Intel WebGPU GPUs. |
| **Host Runtime** | **Node.js 22+** (for local `start.cjs`) or **Docker** (for containerized hosting). |
| **Host RAM** | **8+ GiB free RAM recommended** (guest VM uses 3,840 MiB plus browser/WebGPU overhead). |
| **Guest Disk Images** | Your own locally prepared Carryseed **`rootfs.img`** and **`data.img`** (tested on iOS 26 build `24B156`). Not included in this repo. |

---

## Quick Start

### 1. Prepare Your Own Carryseed Disk Images

Tabphone boots standard Carryseed disk images (`rootfs.img` and `data.img`). Follow the upstream [Carryseed](https://github.com/everettjf/carryseed) setup instructions on your own machine to prepare them, then quit Carryseed before opening Tabphone. Tabphone mounts `rootfs.img` read-only and never modifies your input disk files.

### 2. Launch Tabphone v31 Locally

From the repository root (or an extracted [`outputs/Tabphone-v31.zip`](outputs/Tabphone-v31.zip)):

```sh
node outputs/Tabphone-v31/start.cjs
```

- On macOS, you can also double-click **`Open Tabphone Internet.command`** inside [`outputs/Tabphone-v31/`](outputs/Tabphone-v31/).
- Open the private `http://127.0.0.1:41926/...` URL printed in your terminal in desktop Chromium (keep the terminal open while running).

### 3. Boot iOS in the Browser

1. Drop or choose your local **`rootfs.img`** and **`data.img`** files. They stay strictly on your machine.
2. *(Optional)* Check **Internet access for all apps** before clicking **Start** if you want Safari, Apple Maps, or online apps to reach the internet. Keep it off for offline testing.
3. Click **Start** and keep the tab visible (cold boot takes ~80–90 s on Apple Silicon; repeat warm boots and saved-session restores are much faster).
4. When the Lock Screen appears, click **Swipe up** (or press **Power** if the display sleeps).
5. Click **Save & pause** once on the Home Screen to save a compressed checkpoint in browser OPFS. On your next visit, enable **Instant boot** (or click **Resume saved session**) to return to a live Home Screen in ~2 seconds.

---

## Docker & Self-Hosting

The repository ships a multi-stage, non-root [`Dockerfile`](Dockerfile) (~25 MB runtime image) and [`docker-compose.yml`](docker-compose.yml) serving the prebuilt `Tabphone-v31` browser bundle with `COOP`/`COEP`/`CORP` isolation headers, `/healthz` healthchecks, and optional Wisp relay.

```sh
docker compose up -d --build
```

Verify health:

```sh
curl -s http://127.0.0.1:3000/healthz
# {"ok":true,"release":"Tabphone-v31","relay":true,"clients":0,"maxClients":8}
```

### Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | HTTP / WebSocket listen port |
| `ENABLE_RELAY` | `true` | Enable/disable the outbound Wisp TCP/UDP relay (`false` for strictly offline static hosting) |
| `MAX_RELAY_CLIENTS` | `8` | Maximum concurrent WebSocket relay clients |
| `AUTH_USER` | `tabphone` | HTTP Basic Auth username (used when `AUTH_PASSWORD` is set) |
| `AUTH_PASSWORD` | *(empty)* | **Recommended for public hosts:** enables HTTP Basic Auth on pages and relay |
| `ACCESS_TOKEN` | *(empty)* | **Recommended for public hosts:** requires secret path `/<token>/` |
| `PUBLIC_ORIGIN` | *(empty)* | Pin canonical origin (e.g. `https://tabphone.example.com`) |

> [!WARNING]
> **Never expose the local `start.cjs` server directly to the public internet.** For any internet-facing Docker/Coolify deployment with `ENABLE_RELAY=true`, always place it behind HTTPS and configure `AUTH_PASSWORD` and/or `ACCESS_TOKEN` so your server cannot be abused as an open relay.

---

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Desktop Chromium Tab (COOP/COEP Isolated)"]
    UI["Main Thread (ui.mjs)<br/>Canvas · Touch/Keys · Clipboard · GPS · HUD"]
    SYS["System Worker (worker.mjs)<br/>16 vCPUs · engine-v31.wasm (3,840 MiB)<br/>Linux SMP + ikernel-0.3.1-v31 + iOS User Space"]
    JIT["4× JIT Shards (jit-worker.mjs)<br/>jit-emitter-v31.wasm · 32-Region Super-Merge<br/>TurboFan Pre-Tier-Up"]
    IO["4× I/O + 4× Checkpoint Workers<br/>LocalDisks · OPFS Overlay & Caches<br/>Wasm-SIMD lz4.wasm"]
    GPU["Virtual Metal → WebGPU<br/>metal-bridge (AIR → WGSL) · Direct RAM Zero-Copy<br/>Liquid Glass · VectorKit · WebCodecs"]
  end

  subgraph Host["Local Node.js / Docker Host"]
    SRV["Static Asset Server + Optional Wisp Relay<br/>(start.cjs / docker/server.mjs)<br/>Public IPv4/IPv6 Unicast Only"]
  end

  UI <-->|"SharedArrayBuffer / Messages"| SYS
  SYS <-->|"KJR2 Region Descriptors"| JIT
  SYS <-->|"Async Block I/O & Snapshots"| IO
  SYS <-->|"Direct RAM & Metal Ring"| GPU
  GPU -->|"Hardware Scanout"| UI
  SYS -.->|"Opt-In Wisp WebSocket"| SRV
```

### Key Release Artifacts (`Tabphone-v31`)

| Component | Artifact | Size | Notes |
| --- | --- | ---: | --- |
| **ARM64 Wasm Engine** | `engine-v31.wasm` | 12.30 MB | Exact 80-import / 20-export ABI, 24 MiB/CPU, `KW_V31_PAC_FOLD=1`, `KW_V31_RET_DEAD_NZCV=1`, Binaryen `134.a` SMP barriers |
| **Off-vCPU JIT Emitter** | `jit-emitter-v31.wasm` | 677 KB | Compiles `KJR2` descriptors off vCPU threads (`compileUs = 0` on vCPUs) |
| **Guest Darwin Kernel** | `ikernel-0.3.1-v31` | 1.40 MB | Carryseed `0.3.1` + Tabphone v28–v31 patches (`--lean`, `--jetsam`, Mach IPC fast path, iDroid fixes) |
| **Guest Metal Bundle** | `device-v28.tar` | 2.59 MB | `reims-graphics.bundle` (wire v3) + `metal-link` + `metalprobe` |
| **Portable Bundle** | [`outputs/Tabphone-v31.zip`](outputs/Tabphone-v31.zip) | 8.20 MB | 23 files, verified zero local build-path leaks |

---

## Benchmarks

Measured on Apple M4 Max in headless Chromium 160 (`16 vCPUs / 3,840 MiB`, `memory32`/`table32`), alternating 3-pair cooled ABBA (`outputs/Tabphone-v31` vs frozen `outputs/Tabphone-v30`, `60 s` cooldowns, `3/3 valid: true` on both arms, `compileUs: 0`). Full methodology, ablations, and raw data live in [**`outputs/Tabphone-v31-report.md`**](outputs/Tabphone-v31-report.md) and [**`outputs/Tabphone-v31-results.json`**](outputs/Tabphone-v31-results.json).

| Workload / Metric | Tabphone v31 (Median) | Frozen v30 (Median) | Change | Notes |
| --- | ---: | ---: | ---: | --- |
| **Boot to Lock (`firstGlassSec`)** | **82.57 s** | 94.70 s | **-12.8%** | `-12.1 s` faster cold boot |
| **Boot to Home (`homeSec`)** | **86.72 s** | 98.97 s | **-12.4%** | `-12.3 s` faster cold boot |
| **Zero-Click Instant Boot (OPFS)** | **1.91 s** | 1.92 s | **-0.5%** | `0.03 ms` doorbell re-entry (`1.69–1.91 s`) |
| **Control Center Open** | **3,342 ms** | 3,877 ms | **-13.8%** | — |
| **Settings Cold Launch** | **7,732 ms** | 8,831 ms | **-12.4%** | — |
| **Control Center Drag (5 s)** | **54.00 FPS** | 40.80 FPS | **+32.4%** | **63.1% strict ≤17.5 ms** (`56.40 FPS` / **71.5%** on Instant Boot) |
| **Settings Scroll Cold (5 s)** | **27.00 FPS** | 17.00 FPS | **+58.8%** | `p95` frame time `-53.7%` (`101.0` vs `218.2 ms`) |
| **Settings Scroll Warm (5 s)** | **41.80 FPS** | 37.00 FPS | **+13.0%** | `maxGap` **`-49.2%`** (`112.3` vs `221.2 ms`; `44.00 FPS` Instant Boot) |
| **Unlock Animation** | **43.33 FPS** | 41.33 FPS | **+4.8%** | Peak `55.33 FPS`; `45.3%` vs `27.1%` strict 60 Hz |
| **Home Today View Drag (8 s)** | **22.00 FPS** | 19.13 FPS | **+15.0%** | `p95 -16.6%`; `0` gaps `>200 ms` on Instant Boot |
| **Home Intra Pan / Page 1** | **12.00 / 11.13 FPS** | 8.20 / 9.38 FPS | **+46.3% / +18.7%** | Single-vCPU SpringBoard bound |
| **Stopwatch Digital / Analog** | **29.99 / 29.99 FPS** | 29.98 / 29.99 FPS | **0.0%** | iOS `CADisplayLink` `setFrameInterval:2` (30 Hz cap) |

### Verification Coverage (`Tabphone-v31`)

- **467 / 467** automated JS, Metal, relay, Rust, and 4-CPU SMP unit tests passing (`0` failures, `0` skips; including 500 consecutive snapshot-restore park cycles with 2.65M `sched_setaffinity` calls).
- **57 / 57** Zig engine build/test steps (`99 / 99` QEMU parity, `11 / 11` lockstep, `96,878` off-vCPU emitter parity pairs with `0` mismatches).
- **28 / 28** `ikernel-0.3.1-v31` native ARM64 C++ tests (plain + ASan/UBSan + disassembly checks).
- **9 / 9** browser subsystem gates (`check-completions`, `check-generic-render`, `check-webcodecs-browser`, `check-astc`, `check-rows`, `check-ycbcr`, `renderbox/check`, `check-ipa`, and `relay/check-browser --boot --online` with 18/18 QuartzCore glass checks + HTTP 200 + UDP DNS).
- **4 / 4** WebGPU capability fallback boots (`!astc`, `!shader-f16`, `!float32-blendable`, `maxStorageBuffersPerShaderStage=8`), **5 / 5** single-start reliability boots, **3 / 3** cooled `check-ui.mjs` pairs, Docker smoke test, and **24 / 24** visually inspected screenshots.

---

## Repository Structure

| Path | Purpose |
| --- | --- |
| [`outputs/Tabphone-v31/`](outputs/Tabphone-v31/) | Latest prebuilt portable release (`start.cjs`, browser assets, macOS launcher) |
| [`outputs/Tabphone-v31-report.md`](outputs/Tabphone-v31-report.md) | Full v31 engineering report, ablations, SHA-256 checksums, and verification matrix |
| [`outputs/Tabphone-v31-results.json`](outputs/Tabphone-v31-results.json) | Raw structured benchmark & gate results for v31 |
| [`outputs/Tabphone-v31-screenshots/`](outputs/Tabphone-v31-screenshots/) | 24 verified screenshots from Tabphone v31 |
| [`work/unkernel-lab/`](work/unkernel-lab/) | ARM64 Wasm engine patches (`kw-v*.py`), `ikernel` patches (`v*-ikernel.py`), JIT/IO/checkpoint workers, Wisp relay, packager (`relay/build.mjs`), benchmarks, and test suites |
| [`work/app/`](work/app/) | Browser display, input handling, and Metal-to-WebGPU translation (`virtual-metal.mjs`, `metal-*.mjs`) |
| [`work/metal-bridge/`](work/metal-bridge/) | Rust AIR-to-WGSL shader compiler targeting WebAssembly |
| [`work/virtual-metal/`](work/virtual-metal/) | Guest graphics bundle (`reims-vgpu` adaptations) and build recipe |
| [`docker/`](docker/), [`Dockerfile`](Dockerfile), [`docker-compose.yml`](docker-compose.yml) | Production Docker / Coolify server, auth guards, and Wisp relay |
| [`assets/`](assets/) | Tabphone vector logos (`logo-light.svg`, `logo-dark.svg`, `icon.svg`) |

---

## Building from Source

Prebuilt binaries are already bundled in `outputs/Tabphone-v31/` — you do **not** need compilers just to run Tabphone.

To rebuild and run the test suites locally (Node.js 24, Docker for ARM64 Linux/Zig/ikernel cross-builds, Rust toolchain for `metal-bridge` / `astc`):

```sh
# 1. Run host, JIT, Metal, and relay unit tests
(cd work/unkernel-lab && node --test test-v31-host.mjs test-v30-host.mjs test-v29-host.mjs test.mjs)
node --test work/app/metal-tests.mjs
(cd work/metal-bridge && cargo test)
(cd work/unkernel-lab/astc && cargo test)

# 2. Rebuild the portable release package from current sources
node work/unkernel-lab/relay/build.mjs outputs/Tabphone-v31
node work/unkernel-lab/relay/check.mjs outputs/Tabphone-v31

# 3. (Optional) Rebuild engine-v31.wasm + jit-emitter-v31.wasm or ikernel-0.3.1-v31
#    See work/unkernel-lab/kw-rebuild.sh and work/unkernel-lab/build-ikernel-v31.sh
```

See [`work/unkernel-lab/README.md`](work/unkernel-lab/README.md) and [`work/README.md`](work/README.md) for full toolchain prerequisites and profiling commands.

---

## Disclaimers & Limitations

Please read carefully before running or deploying Tabphone:

1. **No Apple Software Included (Bring Your Own Disks)**: This project does **not** include, host, link to, or distribute any Apple operating system images, IPSWs, `rootfs.img`, `data.img`, dyld shared caches, Metal shader libraries, or copyrighted third-party `.ipa` files. Users are solely responsible for supplying lawfully obtained Carryseed disk images and ensuring compliance with applicable software licenses and local laws.
2. **Independent Project & Trademarks**: Tabphone is an independent, non-commercial open-source research project. It is **not** affiliated with, endorsed by, sponsored by, or supported by Apple Inc. `Apple`, `iOS`, `iPhone`, `Metal`, `QuartzCore`, `Safari`, `Apple Maps`, `MapKit`, `Swift`, and `Objective-C` are trademarks or registered trademarks of Apple Inc. All other trademarks belong to their respective owners.
3. **Experimental Software — No Warranty**: Tabphone is experimental systems software provided **"AS IS"** without warranty of any kind (see license terms). Crashes, rendering glitches, high RAM/CPU usage, and broken apps are expected across OS updates and hardware configurations. Performance depends heavily on host single-core CPU speed and WebGPU driver quality.
4. **Account, Privacy & Network Security**:
   - **Use test data only.** Do **not** sign into personal Apple Accounts, banking apps, or sensitive credentials inside an experimental emulator.
   - Enabling **Internet access for all apps** connects the *entire* iOS guest (including background services) through the Wisp relay. The relay operator can see destination hostnames, ports, and any unencrypted traffic (guest apps still perform their own TLS and certificate validation).
   - The relay strictly blocks loopback, RFC1918 private, link-local, unique-local, multicast, and IPv4-mapped private IPv6 destinations, but you should still **never** expose an unauthenticated relay (`start.cjs` or Docker without `AUTH_PASSWORD`/`ACCESS_TOKEN`) on a public network.
5. **Known Technical Limitations**:
   - **Unverified / Unsupported Services**: iCloud sign-in, App Store downloads, Apple Pay, Face ID / Touch ID, push notifications (APNs), cellular/SMS, Bluetooth, AirDrop, DRM-encrypted `.ipa` files (FairPlay), local LAN / Bonjour / mDNS discovery, and inbound port forwarding are not supported.
   - **Graphics & Maps**: Apple Maps 2D vector tiles and zoom are verified; satellite imagery, 3D flyover, and turn-by-turn navigation are unverified. Some apps may require unsupported Metal extensions or hardware features.
   - **Frame Rates**: Heavy single-threaded SpringBoard / Today View gestures remain guest-CPU-bound and will drop below 60 FPS; Stopwatch is capped at 30 FPS by iOS itself (`CADisplayLink` interval 2).

---

## Licenses & Upstream Credits

Tabphone combines several open-source components under their respective licenses — each file carries an explicit `SPDX-License-Identifier`:

| Component / Directory | License | Notice / Text |
| --- | --- | --- |
| Browser host, UI, workers, Wisp relay, Metal→WebGPU translator (`work/app/`, `work/unkernel-lab/*.mjs`, `docker/`) | **AGPL-3.0-only** | [`work/LICENSE`](work/LICENSE) |
| ARM64 Wasm engine & Linux SMP patches (`work/unkernel-lab/kw-v*.py`, `jit-emitter.zig`) | **GPL-2.0-only** / **GPL-2.0-or-later** | [`outputs/Tabphone-v31/browser/NOTICES.txt`](outputs/Tabphone-v31/browser/NOTICES.txt) |
| Guest Darwin kernel adaptations & local graphics relay (`work/unkernel-lab/v*-ikernel.py`, `work/virtual-metal/`) | **GPL-3.0-or-later** | [`work/virtual-metal/NOTICE.md`](work/virtual-metal/NOTICE.md) |
| `reims-vgpu` guest graphics bundle | **GPL-2.0-or-later** / **LGPL-3.0-or-later** | [`work/virtual-metal/NOTICE.md`](work/virtual-metal/NOTICE.md) |
| Third-party dependencies (`astc-decode`, `naga`/`wgpu`, `lz4`, `ws`, `ipaddr.js`) | **Apache-2.0** / **MIT** / **BSD** | [`outputs/Tabphone-v31/browser/NOTICES.txt`](outputs/Tabphone-v31/browser/NOTICES.txt) · [`outputs/Tabphone-v31/RELAY-LICENSES.txt`](outputs/Tabphone-v31/RELAY-LICENSES.txt) |

### Standing on the Shoulders of Giants

Tabphone builds on and takes inspiration from remarkable open-source work:

- **[Carryseed](https://github.com/everettjf/carryseed)** — iOS user-space runtime & Darwin compatibility kernel (`ikernel`)
- **[unkernel / Wasmdroid](https://wasmdroid.dev)** — WebAssembly ARM64 SMP Linux kernel & `kwemu` JIT foundation
- **[reims-vgpu](https://github.com/steelbrain/reims-vgpu)** — Guest virtual graphics bundle & wire protocol
- **[x86sim / iDroid](https://github.com/x86sim/x86sim)** — Clean-room inspiration for v31 kernel stability, lean daemon profiles, Jetsam reclamation, and PAC-NOP optimizations
- **[wgpu / naga](https://github.com/gfx-rs/wgpu)** & **[astc-decode](https://github.com/wwylele/astc-decode)** — Shader translation and ASTC texture decoding
