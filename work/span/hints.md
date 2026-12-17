### Checkpoint training on four cores

Workers used to discard any hot region starts that only they had compiled. In a separate instrumented session from the settled checkpoint, one save after three Clock round trips recorded 52,970 distinct region starts on the main core. The other three workers contributed 38,691 additional starts, bringing the total to 91,661. The 131,072-record limit excluded none of these. These counts describe the code still known to each JIT at shutdown. They exclude locations that were only present in the input checkpoint and were never compiled.

To isolate the effect of those records, a test harness constructed two local Files from the same saved Home Screen. Only the length field in the header and the trailing JIT hints differed. The guest RAM and both disk overlays were identical. Four fresh Chromium sessions used the same previous release of the emulator in the order main, all, all, main. Each ran three round trips with WebGPU enabled. The training session and the traces below are excluded from elapsed times.

| Sample | Clock | Home | Opening response | Closing response | Clock instructions | Home instructions | Passed both frame checks |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Main core, all six | 5.489 s | 3.405 s | 1838 ms | 1234 ms | 2,172 M | 1,176 M | 9 of 12 |
| Main core, first after each restore | 7.398 s | 3.604 s | 2747 ms | 1326 ms | 1,934 M | 1,149 M | 3 of 4 |
| Main core, four later trips | 5.214 s | 3.308 s | 1737 ms | 1203 ms | 2,222 M | 1,241 M | 6 of 8 |
| All cores, all six | 5.174 s | 3.434 s | 1677 ms | 1210 ms | 1,936 M | 1,252 M | 10 of 12 |
| All cores, first after each restore | 7.220 s | 4.142 s | 2928 ms | 1267 ms | 1,652 M | 1,464 M | 4 of 4 |
| All cores, four later trips | 4.545 s | 3.183 s | 1637 ms | 1176 ms | 2,092 M | 1,210 M | 6 of 8 |

The times are medians. The two instruction columns estimate work in millions from periodic samples across all cores. They vary with background activity and the position of the last sample. The frame counts require at least 60 FPS and gaps no greater than 25 ms, calculated before rounding. They cover the animation interval only. No interaction in this comparison met all three response, completion and frame requirements.

