from pathlib import Path
import re
src=Path('README.md')
s=src.read_text()
a=s.index('**Performance.**')
b=s.index('## Start',a)
s=s[:a]+'''**Performance.** All six WebGPU transitions in the latest three round trips passed the animation checks. The longest gap between changed frames was 23.98 ms. Clock reopened in a median 4.87 seconds and returning Home took 4.02 seconds. The [real-time checks](#current-interaction-tests) still fail on first response and total time.

'''+s[b:]
a=s.index(' This test uses generated surfaces.')
b=s.index('### Last full guest timings',a)
s=s[:a]+''' This test uses generated surfaces.

A separate full Chromium run resumed the settled checkpoint and exercised the actual Clock and Home screens. Four Wasm cores and WebGPU ran in the same browser. Clock was already suspended. These measurements cover reopening that app. Other apps and first launches may take longer.

| Cycle | Clock | Home | Opening response | Closing response | Opening FPS | Closing FPS | Opening gap | Closing gap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 7.474 s | 3.890 s | 2455 ms | 1366 ms | 60.03 | 60.00 | 18.15 ms | 18.14 ms |
| 2 | 4.874 s | 4.316 s | 1685 ms | 1119 ms | 60.12 | 60.05 | 18.51 ms | 23.98 ms |
| 3 | 4.683 s | 4.016 s | 1440 ms | 1051 ms | 60.08 | 60.02 | 17.98 ms | 21.08 ms |
| Median | 4.874 s | 4.016 s | 1685 ms | 1119 ms | 60.08 | 60.02 | 18.15 ms | 21.08 ms |

All six WebGPU layer animations passed both frame checks in this session. The browser drew an ordinary canvas at 60.00 Hz before this run, compared with 30.00 Hz during the preceding measurements. The rate change cannot be attributed to the software fix alone. The rates count distinct downsampled canvas images during layer motion. They exclude the delay before the first motion and the wait for a matching iOS swap. These rates say nothing about physical scanout or how many guest frames iOS generated.

Every action missed both the 250 ms response target and its completion deadline. In cycle 3 the Clock icon darkened after 238 ms. Only the matching layer motion counts for response. The final guest swap arrived a median 2.26 seconds after the last opening layer draw and 0.85 seconds after the last closing draw. Across 80 swaps the median time from worker post through GPU completion was 3.19 ms and the 95th percentile was 17.56 ms. The approximate median ARM64 workloads were 2.58 billion instructions for opening and 1.84 billion for closing, including background services.

### Previous guest timings and captures

'''+s[s.index('A fresh desktop Chromium session',b):]
s=s.replace('The previous build in a separate fresh Chromium session on the same host','An earlier control build in a separate fresh Chromium session on the same host')
src.write_text(s)
