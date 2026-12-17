# Tabphone display and performance

Use **Open Tabphone.command** and drag the four shortcuts into Chrome. Choose **Resume**. The display header should say **1170 × 2532** on this Mac. The launcher prefers the new private Home Screen checkpoint in the workspace unless you put your own Tabphone.tps beside the app.

[Home Screen](Tabphone-Home.png) · [Second page](Tabphone-Page2.png) · [Clock](Tabphone-Clock.png) · [Control Center](Tabphone-ControlCenter.png)

## Liquid Glass

**Liquid Glass** appears alongside the session controls once WebGPU starts. Turn it off and on to compare the original frame and the glass effect without restarting iOS. It defaults to on unless the browser reports reduced transparency or forced colors.

Carryseed's software compositor replaces several glass materials with solid system colors. Those frames omit the content behind opaque areas. Tabphone uses WebGPU to approximate the missing backdrop from nearby colors in the same frame and add blur, refraction and edge highlights. It cannot run Apple's native Metal effect or recover detail hidden by the solid fill.

Live tests confirmed glass on the dock and Search across two Home Screen pages, the World Clock tab bar and its selection, and 12 Control Center panels. Other apps, intermediate transition frames and different iOS versions can still show flat controls. Canvas displays the original guest image.

In one four-core Chromium session with glass enabled, Clock reopened in 10.58 seconds and the swipe back to Home took 7.75 seconds. Across 47 direct swaps, the median time from worker post to GPU completion was 4.76 ms. The guest still takes seconds to prepare new frames.

A separate display test repeatedly presented the same 1170 × 2532 frames in Chromium, alternating the switch off and on. Each median covers 40 samples per setting from upload through GPU completion. The test excludes guest execution and physical monitor refresh.

| Screen | Glass off | Glass on |
| --- | ---: | ---: |
| Home | 2.0 ms | 3.8 ms |
| World Clock | 2.0 ms | 3.7 ms |
| Control Center | 2.0 ms | 4.3 ms |

## Display sizing

The earlier compact option requested 640 × 1384 pixels at 2×, giving the guest 320 × 692 logical points. Some icons and controls kept their larger sizes. Scaling that whole frame in the browser also scales the existing overlap. The new default leaves the panel choice to the device. It uses 1170 × 2532 pixels at 3× on the tested iPhone, giving iOS 390 × 844 points. The browser now fits the inner screen to the guest aspect ratio with the bezel outside it. Pointer coordinates follow the same image.

In separate four-core Chromium boots from the three local files, the native and reduced displays both reached Home. The optional 780 × 1688 mode asks for the same point dimensions at 2×. The Lock Screen clock and controls still appeared oversized and dock spacing was tight at that scale. Use the original resolution for this image.

At the original resolution a horizontal pointer swipe reached the page with Weather, Stocks, Find My and Home at the top. No adjacent page intruded at the right edge, the labels fit and all four dock icons were separate. Clock showed the heading, two city names, the times and the selected World Clock tab. The remaining tab icons were missing and the Weather widget showed Unavailable.

A separate restore verified the Liquid Glass switch, recovery after WebGPU device loss, pause and resume, a single local page request and unchanged disk modification times.

## Older sessions

A saved session retains the screen size that iOS used when it started. If the header still says 640 × 1384, load the new checkpoint with the same three original files. Alternatively, save any changes you want to keep, choose **Stop** and **Remove checkpoint**, leave **Reduced resolution** off, and start from the three system files. A new boot can take many minutes. Removing the checkpoint from the picker leaves the file on disk.

The guest system and checkpoints are private. The [source archive](Tabphone-source.zip) contains the reproduction commands and the earlier timing comparisons on the narrow display. The targets of response within 250 ms, Clock within two seconds and Home within one second remain open.
