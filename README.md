# Tabphone

Tabphone runs iOS user space from prepared Carryseed disk images in a desktop Chromium tab. WebAssembly handles ARM64 execution. WebGPU renders translated Metal commands. An optional private relay provides outbound network access. The current build supports 2D Apple Maps, embedded MapKit views and installation of compatible ARM64 IPAs.

## Run the Maps build

Use Node.js 22 or newer and a recent 64-bit Chromium browser with hardware WebGPU, WebAssembly JSPI and shared memory. From the repository root run

```sh
node outputs/Tabphone-Maps/start.cjs
```

Open the private loopback URL printed in the terminal. On macOS you can also double-click **Open Tabphone Internet.command** inside [outputs/Tabphone-Maps](outputs/Tabphone-Maps/).

1. Choose your own prepared `rootfs.img` and `data.img` files. The tested guest build is 24B156.
2. To download Maps tiles, enable **Internet access for all apps** before starting. This also lets background services contact the internet. Use trusted apps and test data.
3. Start iOS and keep the tab visible. Use **Swipe up** at the Lock Screen. Use **Power** if the phone sleeps.

This is an experimental build. Guest changes are temporary. Keep the terminal and tab open during use. The relay is intended for local use only. See the [run guide and limitations](outputs/Tabphone-Maps/README.md).

## Develop

| Path | Purpose |
| --- | --- |
| [Coding agent handoff](outputs/Tabphone-next-agent.md) | Next steps, current benchmarks, profiling commands and acceptance tests |
| [work/unkernel-lab](work/unkernel-lab/README.md) | Current system boot, ARM64 engine patches, relay, installer and test harness |
| [work/app](work/app/) | Browser display, inputs and Metal-to-WebGPU translation |
| [work/metal-bridge](work/metal-bridge/) | Rust shader compiler targeting WebAssembly |
| [work/virtual-metal](work/virtual-metal/NOTICE.md) | Guest graphics driver and build instructions |
| [work/README.md](work/README.md) | Base build, earlier Vetro implementation and component notices |
| [outputs](outputs/) | Packaged builds, source archives, measurements and screenshots |

Use Node 24 for development. For a clean source build, start in `work` with `sh build.sh`, then follow [lab preparation](work/unkernel-lab/README.md#reproduce) and the [relay build steps](work/unkernel-lab/README.md#internet-access-for-the-entire-guest-through-a-private-relay). The prepared workspace instructions in the handoff assume the local toolchains and generated dependencies are available.

Older experiments are preserved in their original relative locations under `work`. Some reference local captures or historical checkouts. Use the Maps build as the current control. The historical [browser performance report](outputs/Tabphone-browser-preview.md) describes separate experiments.

System images, user apps, scratch captures, checkpoints and dependency caches stay local. The small [Hello test app](work/unkernel-lab/hello.m) is built by [build-hello.sh](work/unkernel-lab/build-hello.sh). See the [runtime notices](outputs/Tabphone-Maps/browser/NOTICES.txt), [relay licenses](outputs/Tabphone-Maps/RELAY-LICENSES.txt) and individual component licenses.
