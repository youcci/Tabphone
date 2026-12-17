from results import *
import json
s=Path('batchscan/report.md').read_text()
a=results('prism')
b=results('lines')
m=med(a); passed,gap=stats(a)
intro=Path('chron/docs.py').read_text()
exec(intro[intro.index('intro=f'):intro.index("s=s.replace('A loop")])
s=s.replace('Twenty-two graphics boundaries','Twenty-three graphics boundaries').replace('two color compositing operations','three color compositing operations')
s=s.replace('| QuartzCore color modulation and masked blend |', '''| QuartzCore luma blend | WebGPU computes a pair of integer weights for every combination of background brightness and source alpha. Wasm applies the weights to the two live BGRA inputs. |
| QuartzCore color modulation and masked blend |''')
s=s.replace('The two short color operations require','The modulation and mask operations require')
s=s.replace('The merge uses a single WebGPU dispatch', '''For the luma blend, a single WebGPU dispatch produces 65,536 pairs of weights. The first weight comes from two separately truncated quadratic steps on the background luma. The second depends on the source alpha and the first weight. Four cores share the resulting 256 KiB table. Wasm supplies the same table if WebGPU is unavailable. The table contains no guest pixels. The worker reports how many pixels used each backend on the `[luma]` line.

The bridge verifies the row loop and its pixel function, their executable and readable mappings, the input and destination spans and the temporary stack word. For supported rows of 8 to 256 pixels, Wasm stages the inputs before writing. It accepts exact in-place input and falls back on other overlaps, unsupported layouts or permission failures. Wasm reproduces the stack word, registers and flags after the last translated call. ARM64 handles the final pixel. Like other translated rows, the group can change interrupt timing and when other cores observe intermediate writes.

The merge uses a single WebGPU dispatch''')
s=s.replace('The JIT recognizes a horizontal nearest-neighbor', '''The JIT groups four trips through a loop that fills memory with the same 128-bit vector. It requires a budget of 20 instructions, a counter greater than 256 and a writable page covering the entire group. Wasm reuses both halves of the vector and writes the same 64-bit values in order. Smaller budgets and page boundaries retain the original instruction path.

The JIT recognizes a horizontal nearest-neighbor''')
after=s[s.index('### Horizontal pixel sampling'):]
t=Path('inner/report.py').read_text()
exec(t[t.index("s=s[:s.index('| 1.1 |')]"):t.index('for label,rows in')].replace('stretch/inner-', 'stretch/prism-'))
mod,mask=map(int,re.search(r'\[composite\] (\d+) modulated, (\d+) masked pixels',gpu).groups())
lum=int(re.search(r'\[luma\] (\d+) WebGPU table pixels, 0 Wasm',gpu).group(1))
assert get('lumaTables')==1
s=s.replace('The ninth compute pipeline generated the merge table once. The last worker sample reported',f'Two additional compute passes generated the luma and merge tables once each. The SIMD routines handled {mod:,} modulated pixels and {mask:,} masked pixels. This coverage test overlapped local regression tests and is excluded from the settled comparison. The last worker sample reported {lum:,} pixels using the WebGPU luma table,').replace('pixels using that table and','pixels using the WebGPU merge table and')
s=s.replace('The final loop changes were tested afterward.', 'Subsequent builds ran in sequence. Both timed sessions of the current build ran without a concurrent build or profiler.')
prev=Path('batchscan/report.md').read_text()
s+=prev[prev.index('| Four-register JIT baseline |'):prev.index('\n\nCompared with the build with local loops')]+ '\n'
s+='| With grouped fills and WebGPU luma weights | '+' | '.join(f'{v[0]:.3f}'for fn in [med,first,later] for v in fn(a))+f' | {stats(a)[0]} of 12 |\n'
exec(t[t.index("full=''.join"):t.index('s+=f"""\nThe median time to first motion')].replace("log('inner-'","log('prism-'"))
s+=f"""
Median first motion changed from {med(b)[0][3]:.0f} to {m[0][3]:.0f} ms on opening and {med(b)[1][3]:.0f} to {m[1][3]:.0f} ms on closing. Guest work varied between cycles. Two sessions per build cannot establish a consistent improvement.

| Stage, median ms | Input to guest geometry | Geometry to motion | Input to matching swap | Swap to visible |
| --- | ---: | ---: | ---: | ---: |
"""
for k,vs in zip(['Clock','Home'],phases):s+='| '+k+' | '+' | '.join(f'{v:.2f}' for v in vs)+' |\n'
def count(k):
 return int(re.search(r'\[luma\] (\d+) WebGPU table pixels, 0 Wasm',log('prism-'+k)).group(1))
s+=f"""
Most of the delay to first movement preceded the first matching guest geometry.

### Luma blends and repeated vector fills

The final worker samples in the two timed sessions reported {count('first'):,} and {count('repeat'):,} luma pixels using WebGPU weights. The measurement requires exactly one dispatch per session and zero pixels using a locally built table. That dispatch computes weights. The remaining reads, color arithmetic and writes run in Wasm.

Chromium checked all 65,536 GPU weight pairs. A separate Wasm test exercised the local fallback for the same input domain. A private differential test compared 1,494 rows against the original ARM64 loop, including 195,714 accelerated pixels, page crossings and exact in-place blends. CPU registers, flags, stack and memory matched at the start of the final pixel. Fifteen unsupported cases left state and memory unchanged.

On 65,536 contiguous synthetic pixels, the ARM64 JIT took a median 1.5 ms. The isolated Wasm routine including local table generation took about 0.1 ms, close to the browser timer granularity. This comparison checked every output byte on ten passes, alternating the execution order and timing the last seven. It ran alongside a separate browser test and excludes mapping checks, GPU initialization and the guest's final pixel per row. It cannot predict app latency.

The repeated vector fill test wrote 64 MiB in a median 1.8 ms, down from 2.5 ms over three interleaved runs per build. Each run used three warmups and seven timed samples. Separate cases covered unaligned faults, the end of a page, a 256-byte counter and eight budget cuts around the four-trip boundary.

### Branch and compilation experiments

In two diagnostic round trips a fourfold increase from 131,072 to 524,288 jump-cache entries per core left the proportion of miss exits near 3–4% over a complete action. An experiment making short runs of interpreted code eligible for earlier compilation if a worker had published a matching address yielded medians of 3.901 seconds for Clock and 3.274 seconds for Home. The release keeps the smaller cache and the earlier compilation policy of 96 visits for unseeded code.

"""
s+=after
intro=Path('chron/docs.py').read_text()
exec(intro[intro.index("if Path('lookup/swift-standalone.log')"):intro.index("Path('chron/report.md').write_text(s)")].replace('swift-standalone','prism-standalone'))
s=s.replace('428 Rust library and system tests, 54 native JIT tests','429 Rust library and system tests, 55 native JIT tests').replace('sparse_blocks sampling_preserves\n','sparse_blocks sampling_preserves vector_fill_preserves\n')
s=s.replace('to compare all 262,144 GPU output words with the CPU reference.', 'to compare 262,144 merge output words and all 65,536 luma weight pairs with CPU references.').replace('Set `MERGES=1` to require distance-field merges.', 'Set `LUMA=1` to require brightness-dependent blends and `MERGES=1` to require distance-field merges.').replace('exactly one GPU table dispatch, reuse for live pixels','exactly one GPU dispatch per requested table, reuse for live pixels')
s=s.replace('The ARM64 check uses the single-core browser engine.', 'The ARM64 check uses the single-core browser engine. The vector fill test checks the two distinct lanes, guard bytes, counter and carry.')
Path('dispatch/report.md').write_text(s)
