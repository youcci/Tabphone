from pathlib import Path
src=Path('chron/docs.py').read_text().replace('swift','lines').replace("('With two-way atomics, register, flag and SIMD changes','lines')","('With two-way atomics, register, flag and SIMD changes','swift'),('With grouped fixed-point sampling','lines')").replace("Path('chron/report.md').write_text(s)",'')
src=src.replace('The first reopen after restore improved the most. The four later reopens and returns were slightly slower.', 'The first reopen after restore and the later reopens are separated above because the amount of compilation and guest work can vary substantially.')
exec(src)
s=s.replace('53 native JIT tests','54 native JIT tests').replace('conflicting_atomics sparse_blocks\n','conflicting_atomics sparse_blocks sampling_preserves\n')
s=s.replace('The ARM64 check uses the single-core browser engine.', 'The ARM64 check uses the single-core browser engine. The fixed-point tests cover contiguous and overlapping rows, a page crossing, fractional steps, signed coordinate wraparound and nine instruction budget cuts.')
s=s.replace('The ARM64 JIT can share a page lookup across successive', '''The JIT recognizes a horizontal nearest-neighbor sampling loop by the decoded operations and their register dependencies. When the source step is one pixel, Wasm can group eight samples. Each group checks the budget for 56 ARM64 instructions, the signed coordinate range and the read and write translations. The original 32-bit loads and stores remain in order even when the addresses overlap. The last subtraction sets the flags at the loop boundary. The original body handles partial budgets, page edges, other steps, cache misses and faults. This path is local to the Wasm engine and needs no GPU readback.

The ARM64 JIT can share a page lookup across successive''')
bench=Path('batchscan/bench.log').read_text()
def timing(tag):
 a=re.findall(tag+r'\.html fixed-point sampling median 1,048,576 pixels ([\d.]+) ms',bench)
 assert len(a)==3
 return median(map(float,a))
out=f"""### Horizontal pixel sampling

The single-core Chromium test sampled 4,096 rows of 256 pixels with an integer source step. For 1,048,576 pixels, median time fell from {timing('swift'):.2f} ms before grouping to {timing('lines'):.2f} ms with grouping. Each build ran three times in interleaved order. Each run used three warmups and seven timed measurements. The test checks all 256 outputs, including a separate overlap case where one write supplies the next read.

"""
if Path('batchscan/tally.log').exists() and 'Median seconds' in Path('batchscan/tally.log').read_text():
 ns={}
 exec(Path('batchscan/summary.py').read_text(),ns)
 def totals(k):
  distinct=sum(v[0]for v in ns['d'][k,2])
  other=sum(v[1]for v in ns['d'][k,2])
  return f"{distinct:,} samples ({100*distinct/(distinct+other):.1f}%)"
 out+=f"""A separate two-cycle diagnostic counted {totals('expand')} in groups of eight between input and the matching Clock surface. The two returns to Home used {totals('collapse')} in groups of eight. Each denominator counts all trips through the matching compiled loop in that direction, including scalar fallbacks. These counts cover all four cores. The profiler is excluded from the delivered page.

"""
s=s.replace('### ARM64 cache and branch checks',out+'### ARM64 cache and branch checks')
s=s.replace('### ARM64 cache and branch checks','### ARM64 cache and branch checks before grouping').replace('### Timing inside the guest','### Timing inside the guest before grouping')
s=s.replace('The first observed uniform scale change arrived', 'The first observed uniform scale change arrived').replace('Only the uninstrumented browser test above determines whether the interaction passed.', 'In a follow-up that matched layer identities, the first position change for the opening layer occurred 1,711, 819 and 651 ms after input. The first position writes belonged to other layers. Only the uninstrumented browser test above determines whether the interaction passed.')
s=s.replace('making contiguous rows a candidate for batching.', 'which led to the eight-sample implementation.')
s=s.replace('With two-way atomics only added','With two-way atomic lookups')
Path('batchscan/report.md').write_text(s)
s=s.replace('Relative to the last release, median first motion moved', 'Compared with the build with local loops and two SIMD operations, median first motion moved')
s=s.replace('The first reopen after restore and the later reopens are separated above because the amount of compilation and guest work can vary substantially.', 'The median Clock time fell by 378 ms and the median Home time rose by 9 ms. Guest work varied between cycles.')
s=s.replace('Look for tile operations that can share a WebGPU submission without exposing incomplete results to the CPU.', 'Look for adjacent sampling and color operations that can share a WebGPU submission without exposing incomplete results to the CPU.')
s=s.replace('A diagnostic build of the preceding release counted work across four cores', 'A diagnostic build with local loops and two SIMD operations counted work across four cores')
Path('batchscan/report.md').write_text(s)
