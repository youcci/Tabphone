from pathlib import Path
import subprocess as sp,re
sp.run(['python3','hinge/docs.py','steady'],check=True)
src=Path('hinge/steady-docs.md').read_text()
s=src.replace('The previous build took a median 4.874', 'The build before the ASID change took a median 4.874').replace('The separate graphics test resumed', 'A separate graphics test used the same Wasm binaries before the final layer change. It resumed')
s=s.replace('The release passed 421 Rust library and system tests, 45 native JIT tests and 32 JavaScript tests','The release passed 421 Rust library and system tests, 45 native JIT tests and 34 JavaScript tests')
s=s.replace('A late removal of the window scale after an intermediate swap clears the early model so it cannot restart the drag.', 'A late removal of the window scale after an intermediate swap clears the early model so it cannot restart the drag. After a release proposal, late modifiers may update only a layer that survived the pixel comparison. Once the release proposals expire, the next swap retires the bindings.')
a=s.index('### ARM64 address space tests')
s=s[:a]+'''### What still delays an interaction

Seven additional diagnostic round trips across three development builds sampled the four workers when input arrived, when the first matching guest geometry became available and when the guest produced the destination surface. The table shows medians. Time spent in services running alongside the app contributes to these counts.

| Phase from input | ARM64 instructions | Observed throughput | Throughput needed for the same work by the deadline |
| --- | ---: | ---: | ---: |
| First opening geometry | 293 million | 204 MIPS | 1,172 MIPS |
| First closing geometry | 283 million | 247 MIPS | 1,132 MIPS |
| Clock surface | 2.339 billion | 445 MIPS | 1,170 MIPS |
| Home surface | 1.931 billion | 481 MIPS | 1,931 MIPS |

These estimates divide the median work by the target time. They assume unchanged work and leave no time for presentation. Actual scheduling and the amount of work vary. The eight accelerated image operations recorded zero jobs before the first closing geometry in all seven traces. Reducing the time to first motion needs earlier guest updates or faster ARM64 execution. A useful next measurement is the split between the input service, SpringBoard and background tasks before that first geometry.

The intermediate ASID build averaged about 60 FPS while opening but showed a 167 ms gap when closing. A follow-up trace showed that the live surface no longer matched the previous app window, the last presentation pose or the icon endpoint. The old matcher could use a late modifier to start a new animation over these unrelated pixels. The two new regression tests and a Chromium WebGPU test failed before the fix and passed afterward. The browser test checks three intermediate draws, an unmatched surface and a late modifier. The unmatched surface remains visible.

'''+s[a:]
gate=Path('stretch/steady-gate.log').read_text()
assert 'AssertionError' not in gate and 'SwapEnd frames' in gate
cg,hg=map(float,re.search('Median seconds for Clock and Home ([0-9.]+) ([0-9.]+)',gate).groups())
s=s.replace('The build before the ASID change took',f'''The separate three-cycle test with the earlier limits of ten seconds and 15 FPS passed. It measured a median of {cg:.3f} seconds for Clock and {hg:.3f} seconds for Home. The included captures come from its last cycle after allowing four seconds for Clock and three for Home to settle.

The build before the ASID change took''')
s=s.replace('### Previous guest timings and captures','### Earlier guest timings').replace('The accompanying captures show the settled views in a separate run. ','')
Path('README.md').write_text(s)
