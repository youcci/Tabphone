from pathlib import Path
import re
from statistics import median
old=Path('drive/guard-readme.md').read_text()
start=old.index('The stricter test still fails.')
end=old.index('### Previous settled',start)
template=Path('march/format-results.py').read_text()
template=template[:template.index("s+=f'''\nRun A")].replace("a=parse('guard')","a=parse('drive-strict')").replace("b=parse('guard-release-strict')","b=parse('drive-repeat')")
template=template.replace('Run A also logged guest metrics and motion samples. Run B used the release HTML and the standard measurement script.', 'Both runs used the release HTML with the standard measurement script. A separate control used the same conditions with the preceding build.')
exec(template)
def stats(name):
 r=parse(name)
 return [median(x[d][0] for x in r) for d in [0,1]]
r=stats('guard-release-repeat')
n=stats('drive-repeat')
def name(x):return Path('stretch/'+x+'.log').read_text()
readback=[re.search('(\\d+) SwapEnd frames, worker post through GPU completion in ms, median ([0-9.]+) p95 ([0-9.]+)', name(x)).groups() for x in ['drive-strict','drive-repeat']]
press=[x.split('│')[5].strip() for l in ['drive-strict','drive-repeat'] for x in name(l).splitlines() if re.match('│ [012] ',x)]
assert len(press)==6
measured=[x for x in press if x!='null']
def frames(d):return f'{d[0]} frames with a median of {d[1]} ms and a 95th percentile of {d[2]} ms'
instr=[int(k) for x in ['drive-strict','drive-repeat'] for k in re.findall('millionInstructions: ([0-9]+)', name(x))]
assert len(instr)==12
s+=f'''
Across both runs, {passing} of 12 animations passed both the 60 FPS and 25 ms checks before rounding. After the last opening layer draw, Clock still took a median {m[0][4]/1000:.2f} seconds to appear. High frame rates during motion do not establish that the app accepts input at that rate.

The guest visibly dimmed the Clock icon on {len(measured)} of the six taps. The detected times in milliseconds were {', '.join(measured)}. This separate signal does not count toward the animation test. From the worker posting a direct swap to GPU completion, run A recorded {frames(readback[0])}. Run B recorded {frames(readback[1])}.

In a separate three-cycle run the release passed the earlier target, with median times of 4.824 s for Clock and 5.207 s for Home. With the busier Interactive checkpoint a single round trip took 12.318 s and 14.561 s respectively. That run exercised all six WebGPU rendering paths on 3,489,095 pixels. A 30-event drag test measured a median 0.97 ms for the browser to hand off input to the worker. That figure excludes guest processing and drawing.

### Remaining work

Across these six cycles, the median estimates were {median(instr[::2])/1000:.2f} billion guest instructions to reopen Clock and {median(instr[1::2])/1000:.2f} billion to return Home. The counters cover all four cores and background work, sampled every half second. With the same instruction counts, the time targets would require aggregate throughputs above {median(instr[::2])/2000:.2f} and {median(instr[1::2])/1000:.2f} billion instructions per second respectively. These are estimates based on this workload. Reducing the number of instructions required for a frame can reduce the throughput requirement.

The first priority is the path from touch delivery through backboardd and SpringBoard to the first Core Animation change. Measure the guest work and synchronization delays in that interval separately from the later software rendering. A second priority is the gap between the last interpolated layer and the actual app image. Advancing an animation alone cannot deliver an interactive app. The release includes the raw timing test in `app/measure.mjs`.

### Effect of the ARM64 changes

Immediately before run B, the same test with the preceding build had medians of {r[0]:.3f} s for Clock and {r[1]:.3f} s for Home. Run B had medians of {n[0]:.3f} s and {n[1]:.3f} s. Three cycles in each session and the wide variation between cycles leave the effect on end-to-end latency uncertain. Longer intervals between CPU worker synchronizations did not consistently improve interactions, so the existing interval stays in use.

In a separate Chromium comparison the new decoded instruction cache and half-precision helpers reduced the time for 65,536 iterations of an ARM64 conversion, multiply-add and divide loop from 22.4 ms to 4.8 ms. The repeated-lane FP16 reciprocal square root loop went from 5.9 ms to 4.1 ms. The loop tests check the results, including the inexact flag after division. The larger suite compared 253,952 half divisions against the interpreter, including rounding at the smallest normal and largest finite values.

'''
s+=old[old.index('A separate profiling run sampled'):old.index('In single-core Chromium loop tests')]
s+=old[old.index('Validation passed for 416 Rust'):end].replace('416 Rust','417 Rust')
old=old[:start]+s+old[end:]
a=old.index('**Performance.**')
b=old.index('## Start on a Mac')
old=old[:a]+f'''**Performance.** In six timed Clock round trips from the settled checkpoint, median time was {m[0][0]:.2f} seconds to the app and {m[1][0]:.2f} seconds back to Home. The median layer animation rate was about 60 FPS. The stricter [interaction checks](#current-interaction-tests) still fail.

'''+old[b:]
old=old.replace("The JIT's SIMD helper handles","Each emulated core caches up to 256 decoded SIMD operations with their register usage. Lookup checks the entire 32-bit instruction. Guest register values and rounding state are read fresh on every call. The scalar FP16 path accelerates fused multiply-add, division by a nonzero finite operand and selected signed and unsigned conversions. All results retain the guest's cumulative exception flags.\n\nThe JIT's SIMD helper handles",1)
Path('README.md').write_text(old.replace('Modified 14 December 2026.', 'Modified 15 December 2026.'))
print('medians',m,'passing',passing, 'press',press,'control',r,'new',n)
