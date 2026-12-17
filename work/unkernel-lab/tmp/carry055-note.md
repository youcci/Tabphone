# Carryseed v0.5.5 and Tabphone

Reviewed 16 December 2026. The [v0.5.5 tag](https://github.com/everettjf/carryseed/releases/tag/v0.5.5) and the main branch both pointed to `3cee4aa`. Tabphone's fast browser build uses [v0.3.1](https://github.com/everettjf/carryseed/commit/bd87e21b3bb9a41fcab53dddb2c9ccc596fe2065). I compared all [24 commits and 92 changed files](https://github.com/everettjf/carryseed/compare/v0.3.1...v0.5.5).

## What carries over

| Change | Value for browser execution |
| --- | --- |
| [File timestamps](https://github.com/everettjf/carryseed/blob/v0.5.5/kernel/bsd_fs.cpp#L990-L1008), [group limit](https://github.com/everettjf/carryseed/blob/v0.5.5/kernel/bsd_sysctl.cpp#L81-L85) and [local socket peer IDs](https://github.com/everettjf/carryseed/blob/v0.5.5/kernel/bsd_net.cpp#L1248-L1264) | Useful for apps that depend on those Darwin interfaces. These are small candidates for compatibility testing. |
| [Restart SpringBoard in v0.5.4](https://github.com/everettjf/carryseed/releases/tag/v0.5.4) | Potentially useful when the Home Screen gets stuck and the rest of the guest still responds. The [panel](https://github.com/everettjf/carryseed/blob/v0.5.5/docker/web-panel.py#L840-L847) sends a command handled by the [guest installer](https://github.com/everettjf/carryseed/blob/v0.5.5/guest/installer/idroid-installd.m#L847-L854). Tabphone would need that service and a browser-side control. This cannot repair a dead VM or a rejected shader. |
| [DNS and optional packages in v0.4.0](https://github.com/everettjf/carryseed/releases/tag/v0.4.0) and [per-app selection in v0.5.0](https://github.com/everettjf/carryseed/releases/tag/v0.5.0) | Mostly relevant to a future app compatibility project. The upstream resolver expects host network access. Tabphone currently brings up loopback for local guest services. The browser test kept the existing guest services and disks. |
| [Smoother scrolling, location and shutdown in v0.5.5](https://github.com/everettjf/carryseed/releases/tag/v0.5.5) | These changes affect the Mac app. The scrolling improvement is for its Choose Apps sheet. |

## Graphics and speed

The diff leaves the GPU transport, ISA compatibility code and loader unchanged. The Mac VM launcher change forwards package settings. Carryseed still [uses the Mac's Metal device](https://github.com/everettjf/carryseed/blob/v0.5.5/docs/mac-gpu.md#L1-L9) and [disables RenderBox GPU draws and two Core Animation compute paths](https://github.com/everettjf/carryseed/blob/v0.5.5/docker/entrypoint.sh#L119-L126). Tabphone owns the ARM64-to-Wasm JIT integration and Metal-to-WebGPU translator. Neither gets a new implementation from this release.

## Browser check

I built the v0.5.5 system kernel in a separate directory with the existing loader, foreground scheduling and scalar patches. Both the standard build and the experimental icon-service build linked. The browser test used the standard foreground variant with the experimental 16-worker CPU, normal clock, 3,840 MiB and the existing 24B156 disks. I compared the exported files with the [v0.3.1 run](Tabphone-fold16.json). Only `ikernel-system` changed. The Mac app, package setup, guest installer and root filesystem were outside this test. The first display-only run produced a frame after 18.096 s.
