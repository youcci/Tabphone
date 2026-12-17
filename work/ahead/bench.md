A separate Chromium test checked the arithmetic on synthetic, contiguous spans of 65,536 pixels. It ran the original instructions on the single-core ARM64 JIT and compared every output byte with the isolated Wasm SIMD implementation. Each timing is the median of seven samples after three warmups. Each sample ran 64 passes. The SIMD time includes resetting the first input for each pass. The tests omit page checks, row transfer and dispatch overhead in the live bridge. These figures describe arithmetic throughput only.

| Per 65,536 pixels | ARM64 JIT | Wasm SIMD |
| --- | ---: | ---: |
| Color modulation | 189.1 µs | 12.5 µs |
| Masked blending | 293.8 µs | 25.0 µs |

