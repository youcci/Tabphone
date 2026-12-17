from results import *
s=Path('chron/prior/README.md').read_text()
a=results('swift'); b=results('span')
m=med(a); passed,gap=stats(a)
intro=f"""**Performance.** In six round trips from a saved Home Screen, reopening Clock took a median {m[0][0]:.3f} seconds and swiping Home took {m[1][0]:.3f} seconds. First motion took a median {m[0][3]/1000:.2f} seconds on opening and {m[1][3]/1000:.2f} seconds on closing. The [real-time checks](#current-interaction-tests) still fail. The [repeated comparison](#repeated-comparison-on-the-settled-checkpoint) separates the first action after each restore from the four later actions in each direction.

"""
s=s[:s.index('**Performance.**')]+intro+s[s.index('## Start'):]
s=s.replace('A loop or a register shared between blocks keeps the existing allocation.', 'Two blocks can each access the register at the point of use if at least one writes it and only two accesses remain after eliminating redundant stores. A loop or a register used more widely keeps the existing allocation.')
s=s.replace('Linked system JIT regions pass','''When EQ or NE needs the zero flag across blocks, generated Wasm tests the previous arithmetic or logical result directly if it is still available. Otherwise it reads the bit in the packed flags. Later instructions can still read carry or overflow. A region can skip loading the original arithmetic operands when it neither needs them to calculate incoming flags nor writes new operands. Chained regions with SIMD now check whether the vector bank is live before calling the runtime to load it.

Linked system JIT regions pass''')
s=s.replace('On a miss, the JIT can now populate both','The JIT calculates the page slot and tag once per operation. An LSE instruction looks for a read translation in either cache entry and independently selects a writable entry. A store-exclusive checks the write entries after the monitor matches. A miss still targets the primary entry, where the JIT can populate both')
s=s.replace('51 native JIT tests','53 native JIT tests').replace('second_way_observes nested_branches\n','second_way_observes nested_branches conflicting_atomics sparse_blocks\n')
s=s.replace('The ARM64 check uses the single-core browser engine.', 'The ARM64 check uses the single-core browser engine. It exercises two independently skipped register blocks and cross-page zero tests with and without live SIMD registers.').replace('For the Rust system tests, run the following from', 'A second program checks read-only, write-only and combined cache conflicts and an exclusive update. It verifies all eight memory locations and the number of helper calls. For the Rust system tests, run the following from')
after=s[s.index('### QuartzCore color and mask tests'):]
t=Path('inner/report.py').read_text()
exec(t[t.index("s=s[:s.index('| 1.1 |')]"):t.index('for label,rows in')].replace('stretch/inner-', 'stretch/swift-'))
mod,mask=map(int,re.search(r'\[composite\] (\d+) modulated, (\d+) masked pixels',gpu).groups())
s=s.replace('The ninth compute pipeline generated the merge table once.',f'The ninth compute pipeline generated the merge table once. The SIMD routines handled {mod:,} modulated pixels and {mask:,} masked pixels. This coverage test ran alongside local regression tests and is excluded from the settled comparison.')
s=s.replace('The final loop changes were tested afterward.', 'Subsequent builds ran in sequence. The two timed sessions of the current build ran without a concurrent build or profiler.')
for label,name in [('Four-register JIT baseline','stacklink'),('Two-way probes and merge table','smooth'),('With local loops','inner'),('With local loops and two SIMD operations','span'),('With two-way atomics only added','atom'),('With two-way atomics, register, flag and SIMD changes','swift')]:
 rows=results(name)
 s+=f'| {label} | '+ ' | '.join(f'{v[0]:.3f}'for fn in [med,first,later] for v in fn(rows))+f' | {stats(rows)[0]} of 12 |\n'
exec(t[t.index("full=''.join"):t.index('s+=f"""\nThe median time to first motion')].replace("log('inner-'","log('swift-'"))
s+=f"""
Relative to the last release, median first motion moved from {med(b)[0][3]:.0f} to {m[0][3]:.0f} ms on opening and {med(b)[1][3]:.0f} to {m[1][3]:.0f} ms on closing. The first reopen after restore improved the most. The four later reopens and returns were slightly slower. Two sessions per build cannot establish a consistent improvement.

| Stage, median ms | Input to guest geometry | Geometry to motion | Input to matching swap | Swap to visible |
| --- | ---: | ---: | ---: | ---: |
"""
for k,vs in zip(['Clock','Home'],phases):s+='| '+k+' | '+' | '.join(f'{v:.2f}' for v in vs)+' |\n'
s+="""
Most of the delay to first movement preceded the first matching guest geometry.

"""
s+=Path('chron/jit.md').read_text()
s+=after
if Path('lookup/swift-standalone.log').exists() and 'SwapEnd frames' in log('swift-standalone'):
 rows=parse('swift-standalone')
 st=list(map(float,re.findall(r'Bottom-edge pointer stroke in ms ([0-9.]+)',log('swift-standalone'))))
 assert len(st)==3
 p=med(rows)[1]
 drag=f"""### Direct gestures

A separate three-cycle test started a mouse stroke at 99.7% of the display height, then moved up in twelve steps before release. Timing began at pointer down. All three gestures returned to a live Home surface. The median stroke took {median(st):.0f} ms, the first matching return motion appeared after {p[3]:.0f} ms and Home arrived after {p[0]:.3f} seconds.

An earlier horizontal drag test showed part of the neighboring page at the left edge while the Home icons remained in place. Horizontal paging remains unverified on this version.

"""
 s=s.replace('### Repeated comparison on the settled checkpoint',drag+'### Repeated comparison on the settled checkpoint')
Path('chron/report.md').write_text(s)
