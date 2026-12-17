### Experimental Metal crash and ARM64 profiling

The failure reported in backboardd on build 24B156 came from the combination of `downsample_blur_vert_lph` and `single_pass_blur_3_lph`. The bridge now translates the fragment program from the supplied QuartzCore library. It binds the four sample locations, the narrow blur constants, the guest sampler and the EDR scale. Two browser tests exercise the reported four-attribute, two-slot descriptor with a four-color texture. They check every pixel with alpha division enabled and disabled. This covers that pipeline on this build. A different shader or resource layout can still stop the guest.

The ARM64 JIT used to discard all cached jumps in a 1 GiB range after a page invalidation. It now remembers whether each instruction translation came from a 4 KiB page, a 2 MiB block or a 1 GiB block. It invalidates every cached target in the affected mapping across address spaces. The shared Wasm dispatcher also accepts an already checked jump target and skips a second lookup after a branch miss. It still checks the current instruction limit, including requests from another core to stop.

| Chromium test with 32 code pages | Prior JIT | Updated JIT |
| --- | ---: | ---: |
| Invalidate a code page each lap | 6.1 ms | 2.3 ms |
| Invalidate the adjacent page each lap | 6.4 ms | 2.3 ms |
| Resolved branches for the code-page test | 507,649 | 16,376 |
| Resolved branches for the adjacent-page test | 507,649 | 0 |

Times are medians of seven samples of 65,536 branches after a warm-up. Resolution counts include all eight samples. Each build used the same shader fix. The test checks the final ARM64 register value and includes separate checks for address space invalidations. These short tests isolate cache behavior. They cannot predict app startup time.

Large uploads to WebGPU now reuse a staging buffer of up to 32 MiB. The relay clears each reused span, validates every grant and keeps command records in their own memory. The guest still supplies the current pixels on every request.

