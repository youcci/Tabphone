from pathlib import Path
import re
p=Path('README.md')
s=p.read_text()
log=Path('graphics/direct.log').read_text()
clock,home=[float(v) for v in re.findall(r'frame candidate after ([.0-9]+) s',log)]
count,median,p95=re.search(r'(\d+) SwapEnd frames, worker post through GPU completion in ms, median ([.0-9]+) p95 ([.0-9]+)',log).groups()
report=f"""The guest still takes tens of seconds to open an app and return Home. This test shows that the new commands work. It does not establish a consistent end-to-end speedup. The previous build and release build used the same private four-core checkpoint and display size on the same Mac, each in a fresh Chromium process.

| Trial | Reopen World Clock | Swipe back to Home |
| --- | ---: | ---: |
| Previous WebGPU display | 30.5 s | 30.7 s |
| Direct graphics, visual check | 27.1 s | 33.3 s |
| Direct graphics, launcher check | 23.9 s | 25.3 s |
| Direct graphics, delivery measurement | {clock:.1f} s | {home:.1f} s |

During the visual check, the first Home image came over the guest panel in 6.0 seconds. The following 26 swaps reached WebGPU directly, with zero reported panel fallbacks. At the end of the run the guest had used 22 GPU compute calls and 316,757 local Wasm image operations. The two vImage operations were typically narrow strips. The GPU handled every direct swap, while synchronous image readbacks were too costly for most strips.

In the delivery measurement, the median from posting a direct swap in the VM worker to GPU queue completion was {median} ms across {count} frames, with a 95th percentile of {p95} ms. This includes the worker-to-page handoff, upload, shader, test instrumentation and completion callback. It excludes the guest’s drawing work, copying the guest surface into the packet, waiting for the worker to forward it and monitor scanout. This timing is only the last stage of the frame.

Background activity, app state and guest scheduling cause substantial variability. An earlier display-only prototype reached Clock in 21.7 seconds and returned in 24.9 seconds. Development runs with compute translation ranged from 28.1 to 35.8 seconds for Clock and 28.2 to 41.0 seconds for Home. One of those runs overlapped a build. Use repeated trials to evaluate any proposed improvement."""
assert s.count('TIMINGS')==1
p.write_text(s.replace('TIMINGS',report))
