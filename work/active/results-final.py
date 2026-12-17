from pathlib import Path
import re, statistics
def metrics(name):
    x=Path(name).read_text()
    assert 'AssertionError' not in x
    def numbers(pattern):return list(map(float,re.findall(pattern,x)))
    clock=numbers(r'clock frame candidate after ([.\d]+)')
    home=numbers(r'home frame candidate after ([.\d]+)')
    fps=numbers(r'fps: ([.\d]+)')
    gap=numbers(r'maxGapMs: ([.\d]+)')
    first=numbers(r'firstMs: ([.\d]+)')
    tail=numbers(r'tailMs: ([.\d]+)')
    result=list(zip(clock,home,fps[::2],fps[1::2],[v/1000 for v in gap[1::2]]))
    assert all(max(i[:2])<10 and min(i[2:4])>=15 for i in result)
    swaps,ms=re.search(r'(\d+) SwapEnd frames, .* median ([.\d]+)',x).groups()
    return result, [v/1000 for v in first], [v/1000 for v in tail],swaps,ms
data,first,tail,swaps,ms=metrics('active/release-repeat.log')
pic=metrics('active/proof.log')[0]
assert len(data)==3 and len(pic)==1
p=pic[0]
rows=''
for i,(c,h,u,d,g) in enumerate(data+[list(map(statistics.median,zip(*data)))]):
    rows+=f'| {i+1 if i<3 else "Median"} | {c:.3f} s | {h:.3f} s | {u:.1f} FPS | {d:.1f} FPS | {g:.3f} s |\n'
print(rows)
src=Path('README.md')
s=src.read_text()
a=s.index('| 1 |',s.index('### Settled Home Screen'))
b=s.index('The guest finished a burst',a)
s=s[:a]+rows+f'''
Only an actual guest image matching the World Clock view or the Home grid can end an action. The WebGPU rate counts distinct canvas samples between the first and last layer draws. The guest itself renders fewer frames. In cycle 1 the first visible motion took {first[0]:.2f} seconds after tapping and {first[1]:.2f} seconds after swiping. The final Home frame arrived {tail[1]:.2f} seconds after the last interpolated draw. Across the three cycles the worker forwarded {swaps} direct swaps. Median time from the worker post to GPU completion was {ms} ms. In a separate fresh launcher session, captures confirmed the correct screens at {p[0]:.3f} and {p[1]:.3f} seconds, with layer rates of {p[2]:.1f} and {p[3]:.1f} FPS.

'''+s[b:]
a=s.index('A separate comparison in Chromium used')
b=s.index('### Earlier browser build',a)
s=s[:a]+'''The release also passed the full graphics coverage test using the busier Interactive save. That run sent 492 RenderBox matrices, eight vImage half expansions and five packing operations to WebGPU. It took 13.636 seconds to reopen Clock and 16.365 seconds to return Home. Other CPU tests ran concurrently with this coverage check. It demonstrates the extra image operations and shows that the performance thresholds do not apply to every guest state.

In isolated Chromium CPU tests, the earlier and final builds both verified the exact output of 65,536 iterations per sample. The cold integer loop took 9.6 and 8.2 ms. The two-lane FP32 reciprocal square root estimate used in QuartzCore took 24.0 and 2.3 ms. Invalidating an adjacent page in a loop caused one slow load, down from 65,528. Invalidating the actual data page still caused 65,528 slow loads. The kernel copy test ran 160,000 groups of 16 copies across two alternating table bases. Slow loads and stores each fell from 160,000 to two. The emulator checked the complete sum of the 2,560,000 copied values. These CPU figures cannot isolate how much of the Clock speedup came from the code changes and how much came from the quieter guest.

Validation covered 424 Rust CPU, JIT, MMU, platform, machine and system tests plus 42 separate native JIT tests. A standalone benchmark marked ignored by the native suite was skipped. All 23 app tests passed, including large disk overlays. Browser checks included the hardware WebGPU kernels, separate window and background motion, device loss, software fallback, unchanged base-file timestamps and one local HTTP request.

'''+s[b:]
src.write_text(s)
