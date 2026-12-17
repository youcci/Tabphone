from pathlib import Path
src=Path('hinge/out.py').read_text()
exec(src[:src.index('for k,vs')])
assert len(d)==4 and all(len(vs)==3 for vs in d.values())
p=Path('README.md')
s=p.read_text()
a=s.index('A useful next measurement is the split')
b=s.index('The intermediate ASID build',a)
def frac(kind,stage,idx):
 return statistics.median(v[idx]*100/sum(v) for v in d[kind,stage])
s=s[:a]+f'''A separate instrumented three-cycle run counted guest instructions by privilege level and the address spaces in the same settled checkpoint. Before the first matching layer geometry, SpringBoard accounted for a median {frac('expand',0,1):.1f}% on opening and {frac('collapse',0,1):.1f}% on closing. The display service backboardd accounted for {frac('expand',0,2):.1f}% and {frac('collapse',0,2):.1f}%. After the first geometry, backboardd accounted for {frac('expand',1,2):.1f}% and {frac('collapse',1,2):.1f}% of instructions up to the destination surface. The percentages describe instruction counts. They do not measure time spent waiting on workers or GPU queues. The diagnostic counters and guest identifiers are excluded from the package.

The next optimization targets are SpringBoard execution before the first layer update and backboardd compositing after it. The first requires profiling the ARM64 paths that run on a tap or swipe. The second can benefit from larger drawing operations that require fewer transfers back to Wasm.

'''+s[b:]
p.write_text(s)
