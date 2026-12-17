# Tabphone display and performance

Use **Open Tabphone.command** and drag the four shortcuts into Chrome. Choose **Resume**. The display header should say **1170 × 2532** on this Mac. The launcher prefers the new private Home Screen checkpoint in the workspace unless you put your own Tabphone.tps beside the app.

[Home Screen](Tabphone-Home.png) · [Second page](Tabphone-Page2.png) · [Clock](Tabphone-Clock.png) · [Control Center over Home](Tabphone-ControlCenter.png) · [Control Center over Clock](Tabphone-ControlCenter-Clock.png) · [Control Center over Settings](Tabphone-ControlCenter-Settings.png)

## Liquid Glass

**Liquid Glass** uses material requests from iOS to prepare browser-rendered glass before Carryseed draws its solid substitute. Use the launcher with a multi-core guest and hardware WebGPU. The switch appears beside the session controls and defaults to on unless the browser requests reduced transparency or forced colors. Turning it off restores the original display.

To see the effect, drag from the top-right edge of the phone past the middle. Allow time for Control Center to open. Try it over both the Home Screen and World Clock. The same 12 controls pick up the colors underneath them. The browser can reuse the early blur where the screen still matches, even when iOS updates a widget elsewhere.

**Coverage is partial.** On this guest, Carryseed disables backdrop filters and replaces some glass materials before Core Animation builds the hardware rendering commands. The browser can observe requests from CoreMaterial, UIKit and Control Center at those decisions. It uses its own WebGPU shaders for the blur, refraction and lighting. Apple's original Metal shaders and full layer descriptions are unavailable on this path. The final control shapes and foreground still come from the software-rendered image. A request can prepare a reusable optical profile even when no reliable background is available.

The restored dock and Search were already solid when the session began. Clock's offscreen tab bar still needed a nearby-color estimate. Some shapes can be missed or misidentified. Unrecognized controls and Canvas keep their original pixels. Gestures and launches can still take seconds.

In four-core Chromium runs at 1170 × 2532, Control Center over Home, World Clock and Settings used a WebGPU backdrop prepared on a verified request. Over Home, the browser combined it with updated samples from the compositor. Over Clock and Settings, it used the early blur directly. All three runs displayed 12 controls with the module profile. On the Settings page itself, iOS emitted glass and backdrop requests, but its floating Search control had no recognized mask and still overlapped the list. In a separate app test with generated surfaces the renderer accepted a matching backdrop and rejected an unrelated one. These checks cover rendering correctness. They do not measure gesture latency. One concurrent checkpoint test timed out waiting for the first display frame. The isolated retry succeeded.

## Display sizing

The earlier compact option requested 640 × 1384 pixels at 2×, giving the guest 320 × 692 logical points. Some icons and controls kept their larger sizes. Scaling that whole frame in the browser also scales the existing overlap. The new default leaves the panel choice to the device. It uses 1170 × 2532 pixels at 3× on the tested iPhone, giving iOS 390 × 844 points. The browser now fits the inner screen to the guest aspect ratio with the bezel outside it. Pointer coordinates follow the same image.

In separate four-core Chromium boots from the three local files, the native and reduced displays both reached Home. The optional 780 × 1688 mode asks for the same point dimensions at 2×. The Lock Screen clock and controls still appeared oversized and dock spacing was tight at that scale. Use the original resolution for this image.

At the original resolution a horizontal pointer swipe reached the page with Weather, Stocks, Find My and Home at the top. No adjacent page intruded at the right edge, the labels fit and all four dock icons were separate. Clock showed the heading, two city names, the times and the selected World Clock tab. The remaining tab icons were missing and the Weather widget showed Unavailable.

A separate restore verified the Liquid Glass switch, recovery after WebGPU device loss, pause and resume, a single local page request and unchanged disk modification times.

## Older sessions

A saved session retains the screen size that iOS used when it started. If the header still says 640 × 1384, load the new checkpoint with the same three original files. Alternatively, save any changes you want to keep, choose **Stop** and **Remove checkpoint**, leave **Reduced resolution** off, and start from the three system files. A new boot can take many minutes. Removing the checkpoint from the picker leaves the file on disk.

The guest system and checkpoints are private. The [source archive](Tabphone-source.zip) contains the reproduction commands and the earlier timing comparisons on the narrow display. The targets of response within 250 ms, Clock within two seconds and Home within one second remain open.
