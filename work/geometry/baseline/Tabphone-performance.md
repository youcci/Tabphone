# Tabphone performance

**The next target is faster guest response.** In six round trips, SpringBoard and the other guest processes took a median 1.35 seconds to supply matching window geometry when opening Clock and 1.11 seconds when returning Home. Either interval alone exceeds the 250 ms response budget.

## What reached the screen

Desktop Chromium ran the iOS user space from a local Carryseed installation. ARM64 execution stayed in four browser Wasm workers. WebGPU drew the window motion and handled supported image operations. Two fresh browser sessions each started from the same saved Home Screen and reopened a suspended Clock app three times. These figures measure reopening. A first launch after a cold boot can take much longer.

| Median over six trips | Clock | Home | Target |
| --- | ---: | ---: | --- |
| First matching visible motion | 1,356 ms | 1,118 ms | Under 250 ms each |
| New matching guest image | 3.960 s | 3.076 s | Under 2 s and 1 s respectively |

The first reopen in each session took a median 6.542 seconds. The four subsequent reopens took a median 3.876 seconds. The default launcher still uses the original checkpoint, so these numbers cannot establish the effect of collecting more JIT hints.

9 of 12 animations passed both frame checks, at least 60 FPS and a maximum 25 ms gap. The longest gap was 27.1 ms. None of the twelve actions met the response or completion deadline. The frame checks measure changes on the browser canvas during motion. They exclude the waits at either end. A separate pointer test returned to Home on all three bottom-edge swipes in a median 3.264 seconds.

[Clock capture](Tabphone-Clock.png) · [Home Screen capture](Tabphone-Home.png)

Clock's bottom controls are clipped and Weather is unavailable on the tested display. A matching image alone cannot confirm the app accepts input.

## Where the time goes

| Interval | Opening Clock | Returning Home |
| --- | ---: | ---: |
| Input to matching guest geometry | 1,346.3 ms | 1,111.0 ms |
| Geometry to first visible layer motion | 9.5 ms | 8.9 ms |
| Geometry to matching surface from guest | 2,645.4 ms | 2,058.5 ms |
| Surface handoff through GPU completion | 2.9 ms | 3.3 ms |

The two intervals starting at geometry overlap. Each median was calculated independently. The final row measures delivery of an already produced surface. Earlier GPU and CPU drawing work contributes to the rows above it.

## What changed

Checkpoints now retain the hot code locations learned by all workers. The other three workers contributed 38,691 of the 91,661 distinct locations recorded in one training session. The JIT still checks the current mappings and reads the guest instructions anew. Using apps and saving a new checkpoint collects new hints.

A controlled comparison changed only the hints and their length, holding the browser build, guest memory and disk overlays fixed. Four fresh sessions ran in the order main worker, all workers, all workers, main worker. Each session ran three trips. The measurement above uses the final build and the original save.

| Median in the controlled comparison | Main worker only | All workers |
| --- | ---: | ---: |
| Clock reopen | 5.489 s | 5.174 s |
| Return Home | 3.405 s | 3.434 s |
| First opening motion immediately after restore | 2,747 ms | 2,928 ms |

The hint change preserved more learned locations. Evidence for a consistent speedup is mixed. The first opening response regressed in this small sample. A separate download and restore test verified 96,256 unique hints and another complete Clock round trip.

## Next experiments

1. **Profile the translated code before each return.** Returns accounted for roughly four out of five cold dispatcher misses before matching geometry. In a separate diagnostic, zero-step cold lookups and intervening interpreter work accounted for about 20% of sampled SpringBoard worker time opening and 18% closing. Workers overlap, so those estimates cannot be subtracted from the wall time. Measure compilation, register transfers and memory translation inside the remaining JIT time. Compare those costs with reusing decoded instructions for the short interpreted paths. Compiling past every call already made launches slower.
2. **Reduce rendering work after geometry.** Trace adjacent QuartzCore operations in backboardd on the same tiles. Test keeping intermediate results on WebGPU only when no other core or memory alias can observe them before the final write. Check pixels and floating-point flags against the ARM64 path.
3. **Repeat the same launch and swipe tests.** Report the first trip after restore separately. Count only matching guest-driven motion and fresh destination images. The [source archive](Tabphone-source.zip) contains the reproduction commands and full results in its README.
