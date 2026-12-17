# Tabphone display and performance

Use **Open Tabphone.command** and drag the four shortcuts into Chrome. Choose **Resume**. The display header should say **1170 × 2532** on this Mac. The launcher prefers the new private Home Screen checkpoint in the workspace unless you put your own Tabphone.tps beside the app.

[Home Screen](Tabphone-Home.png) · [Second page](Tabphone-Page2.png) · [Clock](Tabphone-Clock.png) · [Control Center over Home](Tabphone-ControlCenter.png) · [Control Center over Clock](Tabphone-ControlCenter-Clock.png) · [Control Center over Settings](Tabphone-ControlCenter-Settings.png)

## Liquid Glass

**Liquid Glass** uses material requests from iOS to prepare browser-rendered glass before Carryseed draws its solid substitute. Use the launcher with a multi-core guest and hardware WebGPU. The switch appears beside the session controls and defaults to on unless the browser requests reduced transparency or forced colors. Turning it off restores the original display.

To see the effect, drag from the top-right edge of the phone past the middle. Allow time for Control Center to open. Try it over both the Home Screen and World Clock. The same 12 controls pick up the colors underneath them. The browser can reuse the early blur where the screen still matches, even when iOS updates a widget elsewhere.

**The new path translates four original QuartzCore background functions.** When glass is enabled, a browser worker reads the framework's Metal library from the attached data disk and translates compatible AIR fragment programs to WGSL in Wasm. WebGPU compiles them once per session. Hover over the Liquid Glass switch to check whether the last frame used a translated pipeline. The HTML and source archive contain no Apple shader libraries or generated shader programs.

**Coverage is partial.** Carryseed's software renderer does not submit Metal command buffers. The browser chooses a function from the detected control shape, supplies an estimated distance field and material parameters, and samples a single filtered backdrop level. The blur, lighting, tint and foreground preservation still use Tabphone's own code. Missing libraries, unsupported functions and devices without WebGPU retain the existing fallback paths. This does not reproduce the entire Apple rendering pipeline.

The restored dock and Search were already solid when the session began. Clock's offscreen tab bar still needed a nearby-color estimate. Some shapes can be missed or misidentified. Unrecognized controls and Canvas keep their original pixels. Gestures and launches can still take seconds.

I tested the native 1170 × 2532 display in four-core Chromium. The dock, Home Screen Search, World Clock bar and selected tab used translated programs. Control Center drew 12 tiles. On the Settings page, iOS emitted glass and backdrop requests, but its floating Search control had no recognized mask and still overlapped the list. These checks cover rendering correctness. They do not measure gesture latency.

A separate WebGPU test translated the library on the same disk. It verified all four pipelines, matching BGRA and RGBA output, color changes on a split background, white levels and preservation of icon and text pixels. Clearing the Metal face color matrix changed a white sample from RGB (250, 253, 255) to (72, 75, 77). The test also checked the fallback for an invalid disk and invalid shader.

## Display sizing

The earlier compact option requested 640 × 1384 pixels at 2×, giving the guest 320 × 692 logical points. Some icons and controls kept their larger sizes. Scaling that whole frame in the browser also scales the existing overlap. The new default leaves the panel choice to the device. It uses 1170 × 2532 pixels at 3× on the tested iPhone, giving iOS 390 × 844 points. The browser now fits the inner screen to the guest aspect ratio with the bezel outside it. Pointer coordinates follow the same image.

In separate four-core Chromium boots from the three local files, the native and reduced displays both reached Home. The optional 780 × 1688 mode asks for the same point dimensions at 2×. The Lock Screen clock and controls still appeared oversized and dock spacing was tight at that scale. Use the original resolution for this image.

At the original resolution a horizontal pointer swipe reached the page with Weather, Stocks, Find My and Home at the top. No adjacent page intruded at the right edge, the labels fit and all four dock icons were separate. Clock showed the heading, two city names, the times and the selected World Clock tab. The remaining tab icons were missing and the Weather widget showed Unavailable.

A separate restore verified the Liquid Glass switch, recovery after WebGPU device loss, pause and resume, a single local page request and unchanged disk modification times.

## Older sessions

A saved session retains the screen size that iOS used when it started. If the header still says 640 × 1384, load the new checkpoint with the same three original files. Alternatively, save any changes you want to keep, choose **Stop** and **Remove checkpoint**, leave **Reduced resolution** off, and start from the three system files. A new boot can take many minutes. Removing the checkpoint from the picker leaves the file on disk.

The guest system and checkpoints are private. The [source archive](Tabphone-source.zip) contains the reproduction commands and the earlier timing comparisons on the narrow display. The targets of response within 250 ms, Clock within two seconds and Home within one second remain open.
