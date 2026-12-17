## Liquid Glass

**Liquid Glass** appears alongside the session controls once WebGPU starts. Turn it off and on to compare the original frame and the glass effect without restarting iOS. It defaults to on unless the browser reports reduced transparency or forced colors.

Carryseed's software compositor replaces several glass materials with solid system colors. Those frames omit the content behind opaque areas. Tabphone uses WebGPU to approximate the missing backdrop from nearby colors in the same frame and add blur, refraction and edge highlights. It cannot run Apple's native Metal effect or recover detail hidden by the solid fill.

I verified the dock and Search on both Home Screen pages, the World Clock tab bar and its selection, and 12 Control Center panels. Other apps, intermediate transition frames and different iOS versions can still show flat controls. Canvas displays the original guest image.

In one four-core Chromium session with glass enabled, Clock reopened in 10.58 seconds and the swipe back to Home took 7.75 seconds. Across 47 direct swaps, the median time from worker post to GPU completion was 4.76 ms. The guest still takes seconds to prepare new frames.

A separate display test repeatedly presented the same 1170 × 2532 frames in Chromium, alternating the switch off and on. Each median covers 40 samples per setting from upload through GPU completion. The test excludes guest execution and physical monitor refresh.

| Screen | Glass off | Glass on |
| --- | ---: | ---: |
| Home | 2.0 ms | 3.8 ms |
| World Clock | 2.0 ms | 3.7 ms |
| Control Center | 2.0 ms | 4.3 ms |
