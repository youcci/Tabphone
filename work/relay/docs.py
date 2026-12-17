from results import *
import json
s=Path('relay/base/README.md').read_text()
a=results('stacklink')
b=results('arc')
m=med(a)
passed,gap=stats(a)
assert all(f[3]>=250 for row in a for f in row) and all(row[0][0]>=2 and row[1][0]>=1 for row in a)
intro=f"""**Performance.** In six round trips from a saved Home Screen, reopening Clock took a median {m[0][0]:.3f} seconds and swiping Home took {m[1][0]:.3f} seconds. The median time to the first visible motion was {m[0][3]/1000:.2f} seconds on opening and {m[1][3]/1000:.2f} seconds on closing. The [real-time checks](#current-interaction-tests) still fail. See the [repeated comparison](#repeated-comparison-on-the-settled-checkpoint) for the first reopen after each restore and the four later reopens.

"""
s=s[:s.index('**Performance.**')]+intro+s[s.index('## Start'):]

s=s.replace('Linked system JIT regions pass X0, X1, the instruction count','Linked system JIT regions pass X0, X1, the link register X30, the stack pointer SP, the instruction count')
s=s.replace('48 native JIT tests','49 native JIT tests').replace('tlbi_forgets_grouped conditional_registers','tlbi_forgets_grouped conditional_registers nested_link_and_stack')
before=s[:s.index('| Session and cycle')]
after=s[s.index('On this Mac a separate interpreter test'):]
after=after.replace('Before motion, the next CPU experiment should measure whether keeping more registers live across frequently repeated return paths saves time in SpringBoard. ', '')
s=before+"""| Session and cycle | Clock | Home | Opening response | Closing response | Opening FPS | Closing FPS | Opening gap | Closing gap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
"""
for i,r in enumerate(a):
 s+=f'| {i//3+1}.{i%3+1} | {cells(r)} |\n'
g0,g1=map(float,re.search('Median seconds for Clock and Home ([0-9.]+) ([0-9.]+)',Path('stretch/stacklink-gate.log').read_text()).groups())
gpu=Path('stretch/stacklink-coverage.log').read_text()
def get(k):
 return int(re.search(k+": '([0-9]+)'",gpu).group(1))
assert all(get(x)>0 for x in 'resamples blends expansions masks tints halfSpans matrices packs'.split())
c,h=re.findall(r'frame candidate after ([0-9.]+) s',gpu)
def corners(t): return tuple(map(int,re.search(r'\[corners\] (\d+) Wasm pixels, (\d+) reused',t).groups()))
pixels,reused=corners(gpu)
s+=f"""| Median | {cells(m)} |

{passed} of the twelve animations met both frame requirements using unrounded measurements. The longest interval between distinct frames was {gap:.2f} ms. The final guest swap arrived a median {m[0][4]/1000:.2f} seconds after the last opening layer draw and {m[1][4]/1000:.2f} seconds after the last closing draw. All twelve actions missed the first-motion and matching-surface deadlines.

The previous ten-second and 15 FPS requirement passed in a separate three-cycle test with median times of {g0:.3f} seconds for Clock and {g1:.3f} seconds for Home. The captures come from the last cycle, four seconds after a matching Clock image and three seconds after a matching Home image. Clock still shows clipped controls at the bottom. Recognizing an image cannot establish that all controls are drawn or the app is ready for further input.

On the busier Interactive checkpoint the launcher test exercised all eight GPU paths on {get("processedPixels"):,} pixels, including {get("matrices"):,} RenderBox matrices, {get("tints"):,} QuartzCore tints and {get("halfSpans"):,} half-float spans. The last worker sample reported {pixels:,} translated corner pixels including {reused:,} reused results. Clock took {c} seconds and Home took {h} seconds. The largest interval between changed frames in this test was {max(map(float,re.findall('maxGapMs: ([0-9.]+)',gpu))):.2f} ms.

### Repeated comparison on the settled checkpoint

The first pair ran the four-register build before the prior two-register build. A second pair reversed the order. The table shows medians in seconds for six actions per direction, then the two first actions after restore and the four later actions separately.

| Sample | Prior Clock | Current Clock | Prior Home | Current Home |
| --- | ---: | ---: | ---: | ---: |
"""
for label,fn in [('All',med),('First after restore',first),('Subsequent',later)]:
 x,y=fn(b),fn(a)
 s+=f'| {label} | {x[0][0]:.3f} | {y[0][0]:.3f} | {x[1][0]:.3f} | {y[1][0]:.3f} |\n'

full=''.join(log('stacklink-'+suffix)for suffix in ['first','repeat'])
total,reuse=map(sum,zip(*(corners(log('stacklink-'+suffix)) for suffix in ['first','repeat'])))
hand=lambda kind:median(map(float,re.findall('Input handoff '+kind+' ([0-9.]+) ms',full)))
posts=re.findall(r'(\d+) SwapEnd frames, worker post through GPU completion in ms, median ([0-9.]+) p95 ([0-9.]+)',full)
assert len(posts)==2
s+=f"""
The median time to first motion changed from {med(b)[0][3]:.0f} to {m[0][3]:.0f} ms on opening and {med(b)[1][3]:.0f} to {m[1][3]:.0f} ms on closing. The prior build met both frame requirements during {stats(b)[0]} of twelve animations. Its longest gap was {stats(b)[1]:.2f} ms. Every interval on the four-register build was under 25 ms. Four animations averaged just under 60 FPS. The four-register build had a shorter median reopening time and a longer median Home time. It was slower in both directions on the first action after restore. The amount of guest work varied across sessions and two runs per build cannot establish a consistent improvement in app latency.

The median delay from browser input to the coordinator worker was {hand('0'):.2f} ms on presses and {hand('swipe'):.2f} ms on swipes. The time from a worker posting an image to GPU completion was a median {posts[0][1]} ms over {posts[0][0]} direct swaps in the first session and {posts[1][1]} ms over {posts[1][0]} in the second. These figures exclude the time the guest spends producing an image.

### Passing ARM64 registers between regions

In three diagnostic round trips the previous JIT counted loads and stores of general registers within generated Wasm across all four cores. The medians below exclude dispatcher entry and chain exits. Each column gives millions of accesses. The new path passes X30 and SP as arguments alongside X0 and X1. It still loads the four values at chain entry and writes them to the CPU state at chain exit.

| Input to first guest geometry | Compiled region entries | X30 reads | X30 writes | SP reads | SP writes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Opening | 20.60 | 12.05 | 10.16 | 8.37 | 7.13 |
| Closing | 19.80 | 11.59 | 9.66 | 7.75 | 6.67 |

The browser test runs 262,144 nested ARM64 calls across three executable pages. It preserves the outer return address either in a register or on the guest stack. The table shows medians in milliseconds across three interleaved runs per build. Each run takes seven timed samples after three warmups. The last column checks a separate sparse branch loop.

| Values passed | Register save | Stack save | Sparse branch |
| --- | ---: | ---: | ---: |
| X0, X1 | 2.60 | 3.40 | 0.70 |
| X0, X30 | 2.50 | 3.10 | 0.70 |
| X0, X1, X30 | 2.60 | 3.30 | 0.70 |
| X0, X1, X30, SP | 2.30 | 3.10 | 0.70 |
| X0, X1, X30, SP, X8 | 2.30 | 3.30 | 0.70 |

The four-register version tied for the fastest median in both nested tests. The native regression compares interpreter and JIT state around nested calls, budget stops and a fault in the inner callee. The browser test checks the observed link, stack and accumulated result.

STUDY_TEXT
### Corner rendering tests

Across the two timed sessions the last worker samples counted {total:,} pixels handled by the corner routine including {reuse:,} reused results ({100*reuse/total:.1f}%). These counters include idle time and intermediate screens. Each accepted pixel would otherwise run 171 ARM64 instructions. Different scheduling can affect the number of frames that iOS renders.

"""
s+=after
s=s.replace('STUDY_TEXT',Path('relay/study.md').read_text())
s=s.replace('Only a direct guest swap matching the destination can finish the two-second reopen or one-second return.', 'A matching motion command must be posted after the input. Only a direct guest swap posted after input and matching the destination can finish the two-second reopen or one-second return. The worker and GPU timing breakdown uses the same browser time origin for the input, worker posts and queue completions.')
s=s.replace('The ARM64 check uses the single-core browser engine.', 'The ARM64 check uses the single-core browser engine. It runs nested calls with register and stack saves across three code pages, including instruction budget exits.')
assert len(s.splitlines())>600
Path('README.md').write_text(s)
