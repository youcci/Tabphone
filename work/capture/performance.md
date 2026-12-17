# Tabphone display and performance

Use **Open Tabphone.command** and drag the four shortcuts into Chrome. Choose **Resume**. The display header should say **1170 × 2532** on this Mac. The launcher prefers the new private Home Screen checkpoint in the workspace unless you put your own Tabphone.tps beside the app.

[Home Screen](Tabphone-Home.png) · [Second page](Tabphone-Page2.png) · [Clock](Tabphone-Clock.png) · [Control Center over Home](Tabphone-ControlCenter.png) · [Control Center over Clock](Tabphone-ControlCenter-Clock.png)

## Liquid Glass

**Liquid Glass** uses WebGPU to simulate translucent controls. The switch appears beside the session controls once WebGPU starts. Turn it off to see the original guest output. It defaults to on unless the browser reports reduced transparency or forced colors.

To try backdrop capture, drag from the top-right edge of the phone down past the middle. Allow time for iOS to open Control Center. On this Mac we verified all 12 panels over Home and World Clock. With the colorful Home Screen underneath, the controls pick up the colors of the widgets and icons. Over the dark Clock window the same controls look dark.

The emulator now captures background colors before a supported QuartzCore source-over operation covers them. Direct display swaps deliver those colors alongside the original pixels. A Control Center pull also samples the visible screen at the start of the gesture, so the browser can fill gaps even if the panel service delivers only a flattened image. It checks the exposed dimmed background for a match before using the samples. WebGPU combines the samples with nearby visible pixels and renders blur, refraction and highlights.

**Limits.** Carryseed’s software configuration replaces several UIKit materials with opaque colors and disables their backdrop filters. The browser does not receive Apple's Metal shaders or the complete material descriptions. The capture works by drawing operation, independently of the app name. Coverage depends on the compositor path and recognized shapes. The restored dock and Search already had solid fills. World Clock’s tab bar was drawn offscreen. These cases still used the nearby-color estimate in testing. Unrecognized controls and Canvas keep the original output.

In a four-core Chromium test at 1170 × 2532, the settled Control Center over Home used 10,199 grid cells, including 1,039 from the current draw. The overlay over Clock used 10,130 cells from the verified pull-down. The Home test also saw newly drawn panels deliver 8,105 samples in a single direct swap before shape checks. The number varies as iOS redraws portions of the display.

A separate Clock round trip took 11.34 seconds to reopen Clock and 15.14 seconds to return Home. The median time from worker post to GPU completion was 3.91 ms over 178 direct swaps. These measurements cover one run, including other local test activity. They do not measure the cost of backdrop capture in isolation. Interaction still takes seconds.

## Display sizing

The earlier compact option requested 640 × 1384 pixels at 2×, giving the guest 320 × 692 logical points. Some icons and controls kept their larger sizes. Scaling that whole frame in the browser also scales the existing overlap. The new default leaves the panel choice to the device. It uses 1170 × 2532 pixels at 3× on the tested iPhone, giving iOS 390 × 844 points. The browser now fits the inner screen to the guest aspect ratio with the bezel outside it. Pointer coordinates follow the same image.

In separate four-core Chromium boots from the three local files, the native and reduced displays both reached Home. The optional 780 × 1688 mode asks for the same point dimensions at 2×. The Lock Screen clock and controls still appeared oversized and dock spacing was tight at that scale. Use the original resolution for this image.

At the original resolution a horizontal pointer swipe reached the page with Weather, Stocks, Find My and Home at the top. No adjacent page intruded at the right edge, the labels fit and all four dock icons were separate. Clock showed the heading, two city names, the times and the selected World Clock tab. The remaining tab icons were missing and the Weather widget showed Unavailable.

A separate restore verified the Liquid Glass switch, recovery after WebGPU device loss, pause and resume, a single local page request and unchanged disk modification times.

## Older sessions

A saved session retains the screen size that iOS used when it started. If the header still says 640 × 1384, load the new checkpoint with the same three original files. Alternatively, save any changes you want to keep, choose **Stop** and **Remove checkpoint**, leave **Reduced resolution** off, and start from the three system files. A new boot can take many minutes. Removing the checkpoint from the picker leaves the file on disk.

The guest system and checkpoints are private. The [source archive](Tabphone-source.zip) contains the reproduction commands and the earlier timing comparisons on the narrow display. The targets of response within 250 ms, Clock within two seconds and Home within one second remain open.
