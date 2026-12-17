# Tabphone ARM64 trial at normal guest speed

The new [ARM64 launcher](Open%20Tabphone%20ARM64%20Lab.command) runs the system in Chromium with unkernel, Carryseed 0.3.1, the ARM64-to-WASM translator, Metal command translation and WebGPU. The three input files stay local. The guest uses 3.75 GiB of RAM and a normal monotonic clock. The older [Glass Lab](Open%20Tabphone%20Glass%20Lab.command) still runs the diagnostic ⅛ clock. Neither version provides real-time interaction.

## What changed

The baseline spent much of its sampled user time in Carryseed's signal entry and instruction emulation. The machine that prepared this disk supports more ARM64 operations than kwemu. Repeating the signal round trip for common shared-library calls left less time for apps.

The accelerated guest reuses Carryseed's instruction translations during startup. The loader prepares selected code sections in the private shared cache once, before launchd forks. It reported 2,002 translated library instructions, in addition to the separate stub pass. The original disk files remain unchanged. The build also uses inline LSE atomics and assigns Linux scheduling priorities inside the guest when a service starts. The browser now bounds queued pointer moves and keeps taps in order.

## Boot observations

The instrumented baseline hit SpringBoard's backlight watchdog and remained on a spinner. I stopped it after about 11 minutes. The old automated unlock attempted to swipe on that spinner. The revised test detects the date, flashlight and camera even when the wallpaper is black. An [earlier uninstrumented run](Tabphone-unkernel.md#full-system-check) recorded icons after 731 seconds with no wallpaper.

The accelerated four-worker guest reached the [Lock Screen](Tabphone-ARM64-4-Lock.png) after 293.6 seconds and the [Home icon grid](Tabphone-ARM64-4-Home.png) after 369.7 seconds. The wallpaper stayed black. A single tap did not produce a visible Clock screen within 180 seconds. This test preceded the input queue change.

