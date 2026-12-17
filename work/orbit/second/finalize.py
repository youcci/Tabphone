from pathlib import Path
import re,sys
exec(Path('hinge/docs.py').read_text().split('name=sys.argv')[0])
src=Path('orbit/prior.md').read_text()
a=src.index('**Performance.**')
b=src.index('## Start',a)
table,m,stats=summary('secondway')
src=src[:a]+f'''**Performance.** In three timed round trips from the settled checkpoint, Clock reopened in a median {m[0][0]:.2f} seconds and returning Home took {m[1][0]:.2f} seconds. First visible layer motion took a median {m[0][3]/1000:.2f} and {m[1][3]/1000:.2f} seconds respectively. The [real-time checks](#current-interaction-tests) still fail.

'''+src[b:]
a=src.index('Two or more successive fixed-offset')
b=src.index('The isolated page',a)
src=src[:a]+'''The ARM64 JIT can share a page lookup across successive integer and SIMD transfers of different widths. It tracks pre-indexed and post-indexed changes to a common base, including aligned stack saves and restores. The fast path checks the entire address range, permissions and alignment before issuing the original transfers in order. It updates the base once. A page crossing, write watch or cache miss uses the individual instructions so faults preserve prior writes, the current base and the correct instruction address. A load into its own integer base ends the group.

Cold register arithmetic and branches run before the interpreter prepares a data bus or copies the translation registers. The processor still checks instruction fetches, interrupts, alignment and execution state. A taken system branch applies the top byte rule to its target. A branch that falls through preserves the tag.

'''+src[b:]
a=src.index('| Cycle |',src.index('### Current interaction tests'))
b=src.index('### What still delays',a)
g0,g1=map(float,re.search('Median seconds for Clock and Home ([0-9.]+) ([0-9.]+)',log('secondway-gate')).groups())
gpu=log('secondway-coverage')
def get(k):
 return int(re.search(k+": '([0-9]+)'",gpu).group(1))
assert all(get(x)>0 for x in 'resamples blends expansions masks tints halfSpans matrices packs'.split())
c,h=re.findall(r'frame candidate after ([0-9.]+) s',gpu)
src=src[:a]+table+'\n'+stats+f'''

The separate three-cycle test with the earlier limits of ten seconds and 15 FPS passed. It measured a median of {g0:.3f} seconds for Clock and {g1:.3f} seconds for Home. The included captures come from its last cycle after allowing four seconds for Clock and three for Home to settle. The Clock capture still shows clipped controls at the bottom. The test stops at a recognizable guest surface, so it cannot establish when all controls are drawn or the app is ready for further input.

Before the mixed transfer and cold interpreter changes, the medians on the same checkpoint were 5.228 seconds for Clock and 3.964 seconds for Home, with first motion at 1486 and 1170 ms. Three cycles per build are too few to attribute the difference in end-to-end times to the CPU changes. A separate two-cycle experiment lowered the compilation threshold from 96 to 36. It took 7.585 seconds on the first opening and 5.207 seconds on the second. The release keeps the original threshold.

A separate graphics test resumed the busier Interactive checkpoint. It exercised all eight GPU paths on {get("processedPixels"):,} pixels, including {get("matrices"):,} RenderBox matrices, {get("tints"):,} QuartzCore tints and {get("halfSpans"):,} half-float spans. Reopening Clock took {c} seconds and returning Home took {h} seconds.

### Mixed memory transfers and cold arithmetic

The single-core Chromium test alternated between the two releases in three pairs. These are medians of the three run medians for each build. The mixed loop includes pre-indexed stores, post-indexed loads, signed integer pairs and scalar loads that clear the high vector lanes. The cold loop uses ADD, SUBS, ADC and a branch. Its instruction count confirms the loop stayed in the interpreter.

| 65,536 iterations | Previous | Current |
| --- | ---: | ---: |
| Mixed loads and stores | 1.80 ms | 0.80 ms |
| Cold arithmetic and branches | 8.00 ms | 7.20 ms |

The browser check also crosses page boundaries. The native parity test compares all registers, exception events, step counts and the RAM hash against single stepping. Its cases include three fault positions, a misaligned base and a group ending exactly at the page boundary.

MEASURE_RESULTS

'''+src[b:]
src=src.replace('### ARM64 address space tests','### Earlier ARM64 address space tests').replace('The release passed 421 Rust library and system tests, 45 native JIT tests','The current release passed 422 Rust library and system tests, 47 native JIT tests')
src=src.replace('It also includes PC-relative SIMD loads, cold', 'It also includes mixed integer and SIMD transfers with writeback, PC-relative SIMD loads, cold')
src=src.replace('cargo test --locked -p vetro-machine --lib cold_fetch','''cargo test --locked -p vetro-machine --lib cold_fetch
cargo test --locked -p vetro-cpu --lib plain_register_steps
cargo test --locked --release -p vetro-jit-native --test sys_parity mixed_runs''')
src=src.replace('MEASURE_RESULTS',Path('orbit/report.md').read_text().strip())
src=src.replace('The fast path checks the entire address range, permissions and alignment', 'The fast path checks both entries of the selected cache slot as needed. It verifies the entire address range, permissions and alignment')
src=src.replace("The browser check also crosses page boundaries.", """A second comparison alternated between the two new builds three times. With two data pages 4 MiB apart competing for a translation slot, the mixed loop took 4.20 ms with the first entry alone and 1.00 ms with both. The single-page case measured 0.80 ms with either version. The additional native test remaps a page with tagged and untagged aliases and verifies both cached addresses after invalidation.

The browser check also crosses page boundaries.""")
src=src.replace('The single-core Chromium test alternated between the two releases in three pairs.', 'The first single-core Chromium comparison alternated between the previous release and the intermediate build with mixed transfers and cold arithmetic in three pairs.').replace('| 65,536 iterations | Previous | Current |','| 65,536 iterations | Previous | Intermediate |')
src=src.replace('cargo test --locked --release -p vetro-jit-native --test sys_parity mixed_runs','cargo test --locked --release -p vetro-jit-native --test sys_parity mixed_runs tlbi_forgets_grouped')
src=src.replace('Three additional round trips counted the instructions', 'On the intermediate build, three additional round trips counted the instructions')
src=src.replace('A region entry can load',Path('orbit/second/report.md').read_text().strip()+'\n\nA region entry can load')
src=src.replace('### Mixed memory transfers and cold arithmetic', Path('orbit/second/comparison.md').read_text().strip()+'\n\n'+Path('orbit/second/conclusion.md').read_text().strip()+'\n\n### Mixed memory transfers and cold arithmetic')
src=src.replace("The current release passed 422 Rust library and system tests, 47 native JIT tests and 34 JavaScript tests including the large disk overlay. One separate native benchmark is marked ignored.\n\n","")
src=src.replace('### Earlier ARM64 address space tests','The current release passed 422 Rust library and system tests, 47 native JIT tests and 34 JavaScript tests including the large disk overlay. One separate native benchmark is marked ignored.\n\n### Earlier ARM64 address space tests')
src=src.replace("The next optimization targets are SpringBoard execution before the first layer update and backboardd compositing after it. The first requires profiling the ARM64 paths that run on a tap or swipe. The second can benefit from larger drawing operations that require fewer transfers back to Wasm.", "Before motion, the next CPU experiment should measure whether keeping more registers live across frequently repeated return paths saves time in SpringBoard. After motion, the main opportunity is to combine larger drawing operations in backboardd so fewer intermediate surfaces travel back to Wasm.")
Path('README.md').write_text(src)
