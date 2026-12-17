### Virtual CPU changes and display requests

In a [separate stock CPU session](Tabphone-locality-session.json) I recorded [aggregate CPU counts](Tabphone-locality.json) from startup through dragging. These are observations of running threads in guest user mode. A CPU change compares consecutive observations of the same thread. A previous compilation compares earlier samples from the same process at the same block address. Neither is a direct measurement of an emulator cache miss.

| Window | User samples | Decoded samples | Decoded samples previously seen compiled only on other CPUs | CPU changes on the SpringBoard leader |
| --- | ---: | ---: | ---: | ---: |
| Boot to unlock | 60,637 | 32,004 | 5.1% | 10.9% |
| Cold Clock | 1,797 | 903 | 4.9% | 11.5% |
| Four reopens | 2,328 | 1,375 | 9.5% | 6.5% |
| Five swipes from Stopwatch | 2,693 | 1,704 | 9.3% | 6.2% |
| Continuous drag | 3,807 | 2,392 | 8.7% | 4.2% |

The SpringBoard leader changed CPU in 31 of 745 comparisons during the drag. Other SpringBoard threads changed CPU in 44.9% of comparisons and display service workers in 56.1%. Of all 2,392 decoded samples during that drag, 1,641 were the first observation at that address for that process. Sampling can miss earlier executions. The evidence gives little reason to pin only the SpringBoard leader to a CPU.

In 7.79 seconds of complete display measurements, 26 of 162 requests had a WebGPU picture ready. Of 136 missing pictures, 132 followed an earlier miss for the same surface ID without another observed Metal write to that ID. Four followed a successful presentation. Two additional pictures arrived from the software panel. A surface can change via software or be reused, so dropping repeated requests could lose real updates. In the full eight seconds, icon samples changed 18 times with a 2.06 s maximum pause. The grid and wallpaper were visible at the end.

### Conditional color transfer

I reproduced the fixed fragment error with two specializations of the guest's QuartzCore shader. The previous translator accepted a stack-based channel count only in a single-block loop. The updated translator also checks a one-arm or two-arm conditional in the loop. It verifies the branch destinations, counter, exit test and block order and keeps the existing maximum of four iterations. The renderer copies the required portion of the color buffer, including the later coefficients these paths need.

The [WebGPU comparison](Tabphone-color-checks.json) tested the old and new WebAssembly compilers with the same renderer. The original passed 28 of 30 specializations and rejected both new cases with the same AIR error as the failed drag. The new one passed all 30, including exact readback of all 1,024 pixels in each new case. One color channel took the upper branch while the other two took the lower branch. Alpha was preserved. The failed session had no shader selector trace, so the exact original variant is unknown. A separate two-plane YCbCr texture request for format 500 was also rejected in that session. This change does not add that format.

