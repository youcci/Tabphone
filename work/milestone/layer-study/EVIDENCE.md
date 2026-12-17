# QuartzCore commit records in the local split cache

Static evidence only. Commands below run from work/. No guest code ran. All addresses are unslid VAs for this image. Read-only mapping via graphics/kernel.py and milestone/layer-study/q.py. classes.py and categories.py decode the relative Objective-C lists. Reproduce with `python3 -B milestone/layer-study/show.py hits` and `python3 -B milestone/layer-study/walk.py 1843b467c:24 184448f80:24 18447abe0:24`. table64.txt contains method entry VAs, the project's FNV over 16 little-endian words, method length and selector. Hash length is always 64 bytes.

Existing perf/rendprof-?.json samples locate CALayer setPosition, setBounds and _copyRenderLayer and CAPresentationModifier write. render/checkarm.mjs analyzes raster spans. It cannot establish a relationship to source layers. The following three *interior* PC candidates need dynamic validation in the WASM emulator, including register availability. Use the same hash guard as table64 and check projected pointers and reads before use.

| PC | FNV | Registers on entry |
| --- | --- | --- |
| 0x1843b467c | 0x4b0e00abf884ef7a | CALayer x22, render layer R x21 |
| 0x184448f80 | 0xce6a69cd11874f48 | CALayer x19, CABasicAnimation x20, render animation A x21 or nil |
| 0x18447abe0 | 0x74a9e829ca5ae909 | CALayer x19, CASpringAnimation x20, A x21 or nil |

Offsets are decimal. P means a 64-bit pointer at the given address.

* Position and bounds getters 0x1842eb4d8 and 0x1842d9418 read f64 pairs XY and XYWH from P(layer+16)+88 and +104. Contents getter 0x18435b7e4 returns P(P(layer+16)+152).
* R is a commit record with conditional fields. 0x1843b2494..26e4 selects typed render content P(R+104) with type byte +12. 0x1843b29d4..2b5c copies position, XYWH and opacity to R+56, +72, +36 (u8) when present. Extra E=P(R+136) via 0x1843505b8. E+168 anchor XY f64, E+192 zPosition f64, E+304 contentsScale f32. Without E, anchor defaults to 0 if R+48 bit 24 is set, otherwise 0.5 in both axes. Scale is u8 R+38. Evidence 0x18433695c and 0x1843506b4. 0x1843b2b78..2c48 and 0x184350810 attach 16 f64 transform at P(E+16)+24 when present.
* 0x1843c7b74, 0x1843b7bf4 and 0x1843c7c34 show T=P(A+40) timing speed f32 T+16, duration/begin/offset f64 +32/+40/+48. P(A+48) may hold four cubic control values. 0x1843cd260 and 0x184491c3c encode key path at A+96. Odd u64 packs first ID in low word shifted right one and second in upper word. Even nonzero points to u32 count then u32 IDs.
* 0x1843c5ffc calls 0x1843cd724, 0x1843f1934, 0x1844921c8 for from, to, by pointers at A+112/+120/+128. Validate each numeric value V by vtable P(V)=0x1e2258ac0, u32(V+12)=64, u32(V+16) in 1,2,4,16 before loading that many f64 from V+24. 0x1843c7190 and 0x1843f2800 convert NSNumber and NSValue. Four-element CGRect values use endpoints (0x1844a0484). Spring only, 0x18447ac90 writes mass/stiffness/damping/velocity f64 +152/+160/+168/+176 and allowsOverdamping byte +184.

The layer identity needs process and lifetime scoping. The content references are opaque. No validated relationship yet to texture pixels, IOSurface ID, render-server instance or framebuffer crop. Missing endpoints, relative time and partial updates require additional context. No playback fidelity or frame rate claim.

## CAPresentationModifier

* CALayer addPresentationModifier at 0x1843c3c04 (FNV 0xa3edbf74af137e81), removePresentationModifier 0x1843fad78 (0x4f844ac53eb06652) take layer x0 and modifier x2. setPresentationModifiers can replace these relationships in bulk. Initial writes can precede attachment. Trace per process and expire identities at dealloc.
* CAPresentationModifier write at interior PC 0x1843af92c (0xf73954f034389213) after CA_copyNumericValue or 0x1843af9a0 (0x08ac22b8da0a1d6d) after shmem validation has x19 modifier, x22 count N matching u64(modifier+48), x21 pointing at N doubles and N velocity doubles. Restrict to known property shapes and finite values. Missing velocity is zeroed via 0x1843af928. Data is borrowed until the write returns.
* M=P(modifier+8), M+32 keypath encoded as A+96 above, M+24 slot, P(M+16) shmem. 0x1843c3a2c..3a64 confirms the keypath, 0x18444bff0 reads M+13 bit 0 as additive, 0x184661378 reads modifier+60 bit 0 as enabled.
* IDs 604 position (0x1842d78d8 to 0x1842d7a44), 84 bounds (0x1842dd218 to 0x1842daaa0), 753 transform (0x1842e3b54), 729 sublayer transform (0x1842e9e5c), 166 corner radius (0x1842e37dc), 573 opacity (0x1842e896c). Apply additive data only with a validated base.
