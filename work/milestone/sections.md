### Core Animation presentation

In a multi-core WebGPU session the display header can switch from **SwapEnd** to **Layers** during a transition. The Wasm emulator observes a small subset of QuartzCore on the prepared iPhone build. It checks instruction signatures and reads the guest’s position, bounds, opacity and uniform scale. These calls still execute normally. A bounded mailbox carries typed values to the coordinator. The worker matches modifiers, their owning layers and the background within one address space and one display interval. It sends normalized geometry to the page. A tap or swipe alone cannot start the compositor.

The WebGPU pass moves the outgoing surface while waiting for the next iOS frame. On an app launch it can shrink and dim Home. When returning it can follow the app window’s center, clip and scale. The pass uses the current display texture only. It approximates the rounded mask and fills exposed regions with diffuse colors sampled from the edges. Some windows can be cropped incorrectly. Incoming app pixels and the actual wallpaper behind a window require a guest swap. Any new frame cancels interpolation immediately. A pause, display sleep, device loss or session end also cancels it. Reduced motion skips the extra presentation.

The bridge does not replace the guest's own software compositing work. Unsupported motion stays on the regular display path. The page can redraw between swaps but cannot make an app accept input earlier. The extra draws are excluded from the launch and return timings and from the iOS frame count. Only the guest can complete the transition.

The observer, matcher and WebGPU pass are in `Vetro/crates/vetro-machine/src/panel_motion.rs`, `app/motion.mjs` and `app/layers.mjs`.

