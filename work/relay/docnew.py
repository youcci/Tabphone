from pathlib import Path
src=Path('curve/docs.py').read_text()
head=src[:src.index("s=s.replace('| RenderBox")].replace('curve/before.md','relay/base/README.md').replace("a=results('arc')","a=results('stacklink')").replace("b=results('trim')","b=results('arc')")
head+="""
s=s.replace('Linked system JIT regions pass X0, X1, the instruction count','Linked system JIT regions pass X0, X1, the link register X30, the stack pointer SP, the instruction count')
s=s.replace('48 native JIT tests','49 native JIT tests').replace('tlbi_forgets_grouped conditional_registers','tlbi_forgets_grouped conditional_registers nested_link_and_stack')
before=s[:s.index('| Session and cycle')]
after=s[s.index('On this Mac a separate interpreter test'):]
after=after.replace('Before motion, the next CPU experiment should measure whether keeping more registers live across frequently repeated return paths saves time in SpringBoard. ', '')
"""
head+=src[src.index('s=before+'):src.index('total,reuse=')].replace('stretch/arc-', 'stretch/stacklink-').replace('the corner build before the general JIT build','the four-register build before the prior two-register build')
head+=r'''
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
assert len(s.splitlines())>600
Path('README.md').write_text(s)
'''
Path('relay/docs.py').write_text(head)
