exec(open('cadence2/finish.py').read())
assert all(x[3]>=250 for row in rows for x in row)
assert all(row[0][0]>=2 and row[1][0]>=1 for row in rows)
def numbers(j):
 r=details(chrono)[j::2]
 return [median(x[k] for x in r)for k in range(4)]
g,c=numbers(0),numbers(1)
initial=med(rows[::3])
warm=med(rows[1:3]+rows[4:])
body=f"""# Tabphone performance

**The next target is faster guest response.** In six round trips, SpringBoard and the other guest processes took a median {g[0]/1000:.2f} seconds to supply matching window geometry when opening Clock and {c[0]/1000:.2f} seconds when returning Home. Either interval alone exceeds the 250 ms response budget.

## What reached the screen

Desktop Chromium ran the iOS user space from a local Carryseed installation. ARM64 execution stayed in four browser Wasm workers. WebGPU drew the window motion and handled supported image operations. Two fresh browser sessions each started from the same saved Home Screen and reopened a suspended Clock app three times. These figures measure reopening. A first launch after a cold boot can take much longer.

| Median over six trips | Clock | Home | Target |
| --- | ---: | ---: | --- |
| First matching visible motion | {v[0][3]:,.0f} ms | {v[1][3]:,.0f} ms | Under 250 ms each |
| New matching guest image | {v[0][0]:.3f} s | {v[1][0]:.3f} s | Under 2 s and 1 s respectively |

The first reopen in each session took a median {initial[0][0]:.3f} seconds. The four subsequent reopens took a median {warm[0][0]:.3f} seconds.

{frames} of 12 animations passed both frame checks, at least 60 FPS and a maximum 25 ms gap. The longest gap was {gap:.1f} ms. None of the twelve actions met the response or completion deadline. The frame checks measure changes on the browser canvas during motion. They exclude the waits at either end. A separate pointer test returned to Home on all three bottom-edge swipes in a median {motion[1][0]:.3f} seconds.

[Clock capture](Tabphone-Clock.png) · [Home Screen capture](Tabphone-Home.png)

Clock's bottom controls are clipped and Weather is unavailable on the tested display. A matching image alone cannot confirm the app accepts input.

## Where the time goes

{phase_table(chrono)}
The two intervals starting at geometry overlap. Each median was calculated independently. The final row measures delivery of an already produced surface. Earlier GPU and CPU drawing work contributes to the rows above it.

## What changed

The ARM64 JIT now finds code within a page using a small index. During two diagnostic Clock round trips both algorithms saw the same {reads:,} word requests and agreed on the translated regions. Replaying those reads took {less:.1f}% less time in the discovery step. This excludes guest memory access, code generation, browser compilation and execution.

Four fresh sessions ran in the order previous, current, current, previous. Each used the same saved Home Screen and three round trips. Both single-core and threaded Wasm changed. Browser presentation and input code stayed the same.

| Median over six trips per build | Previous | Current |
| --- | ---: | ---: |
| Clock reopen | {med(controls)[0][0]:.3f} s | {v[0][0]:.3f} s |
| Return Home | {med(controls)[1][0]:.3f} s | {v[1][0]:.3f} s |
| Opening response | {med(controls)[0][3]:,.0f} ms | {v[0][3]:,.0f} ms |
| Closing response | {med(controls)[1][3]:,.0f} ms | {v[1][3]:,.0f} ms |
| Animations within both frame limits | {stats(controls)[0]} of 12 | {frames} of 12 |

{comment}

A separate save and restore test verified {n:,} unique JIT hints and another complete Clock round trip.

## Next experiments

1. **Find what costs most in translated code.** Count time spent translating memory addresses, calling helpers and transferring between regions before SpringBoard supplies matching window geometry. Check first visits and repeat visits separately.
2. **Reduce rendering work after geometry.** Trace adjacent QuartzCore operations in backboardd on the same tiles. Test keeping intermediate results on WebGPU only when no other core or memory alias can observe them before the final write. Check pixels and floating-point flags against the ARM64 path.
3. **Repeat the same launch and swipe tests.** Report the first trip after restore separately. Count only matching guest-driven motion and fresh destination images. The [source archive](Tabphone-source.zip) contains the reproduction commands and full results in its README.
"""
Path('cadence2/Tabphone-performance.md').write_text(body)
