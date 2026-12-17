### Repeated comparison on the settled checkpoint

Two fresh Chromium sessions per build each ran three round trips with the same strict checks. The second comparison reversed the order of the two builds. Each row gives the median of the six actions in each direction, including the first after each restore.

| Cache lookup | Clock | Home | Opening response | Closing response | Opening FPS | Closing FPS | Opening gap | Closing gap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| One entry per group | 4.683 s | 3.814 s | 1567 ms | 1150 ms | 60.02 | 60.03 | 18.5 ms | 19.3 ms |
| Both entries available | 4.925 s | 3.353 s | 1555 ms | 1168 ms | 60.04 | 60.06 | 17.8 ms | 22.6 ms |
