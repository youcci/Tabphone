# Install an IPA in Tabphone

[Browser site](Tabphone-ipa-site.zip) · [Source and build guide](Tabphone-ipa-source.zip) · [Hello test app](TabphoneHello.ipa)

This is the system-boot lab build. The site host serves static files. The browser handles the guest disks, the IPA transfer and app installation locally. The package excludes the disks and the Hello app. The earlier preview downloads are separate builds.

## Try it on this Mac

1. Open the running site or use [Open Tabphone WebGPU Lab.command](Open%20Tabphone%20WebGPU%20Lab.command) in the prepared workspace. Select **System boot**. Choose `rootfs.img` and `data.img` and click **Start**.
2. Keep the tab visible. If the display sleeps, press **Power**. Once the Lock Screen shows the date, flashlight and camera, click **Swipe up**. Wait for the [Home Screen](Tabphone-ipa-home.png).
3. Click **Install IPA** or drop [TabphoneHello.ipa](TabphoneHello.ipa) onto the installer row. The picker sends the chosen file directly to the running guest. Wait for the installation receipt. iOS can spend several minutes rebuilding its app database, even for this small app.
4. After the installer reports success, give iOS time to add the icon. Click **Open Hello** or use the icon in iOS. The Open button requests a launch. Apps can still fail at launch or encounter unsupported features.
5. The app and its data belong to this session. **Save & pause** is available after the install finishes. **Resume** uses the same tab. Stopping, reloading or closing the tab discards changes.

## Load public data in moschee.io

1. Use the updated launcher or static site and select **System boot**. Check **moschee.io public data** before clicking **Start**. The default is offline.
2. At the Home Screen, install your trusted moschee.io IPA. Wait for the success message, then click **Open moschee.io**. Existing sessions need a fresh boot and install. Stopping a session discards its changes.
3. Continue to the mosque directory. Watch the request count and latest HTTP status under the checkbox. Build 104 uses the staging service. A 401 means the service rejected the client's credentials. If the browser blocks requests, check the exported `_headers` policy and the API's cross-origin settings.

The browser adapts the app's API address only in the unpacked session copy. Your IPA and disks stay unchanged. A virtual connection inside the worker hands public reads to the browser, which contacts the app's API directly over HTTPS. The website host serves static files and never relays API traffic.

When enabled, any process in the guest can send public GET and HEAD requests to the moschee.io staging and production services. The service receives the browser's network address, request path, query and app client identifier. Use trusted builds. Sign-in, writes, push notifications, other sites and images hosted on separate domains are outside this feature. Leave it off to install the app unchanged.

## Browser checks

The updated system kernel provides the live dynamic loader information used by crash reporters during startup. A new boot is required to use it. The browser test checks that an ARM64 iOS process can read the loader header and the list of loaded images. See `check-dyld.mjs` in the source package.

### moschee.io

The original log showed three crashes at the same instruction. Sentry tried to read the Mach-O header of the dynamic loader through a null pointer. The guest kernel had returned success with an empty `TASK_DYLD_INFO` result. The fix uses the active loader in the shared cache. It requires no changes to the IPA.

I tested the patched kernel in Chromium with moschee.io 1.7.0 build 104. Its crash site matched the log, though the exact original IPA is unknown. In the offline run, installation took about 4 minutes 18 seconds. After requesting launch I saw the [welcome screen](Tabphone-moschee-welcome.png) within 13 seconds. **Weiter** opened the [next onboarding screen](Tabphone-moschee-next.png). I returned Home and tapped the icon, which [resumed the same screen](Tabphone-moschee-resume.png). Registration can still take several minutes or stall.

With public data enabled, the same build fetched its configuration and received 11 organizations and 2,322 external mosque records from staging. I verified the [directory and map markers](Tabphone-moschee-data.png), declined the [location prompt](Tabphone-moschee-prompt.png), and used the [iOS keyboard to filter the list](Tabphone-moschee-search.png). Four HTTPS requests returned HTTP 200. The browser reported no errors or changes to the input disks. I tested the staging service only.

The map shows markers over a grid because the Apple Maps base layer is unavailable. The guest logged faults in the separate `videocodecd` service while search kept working. Video playback is unverified. The location dialog requires WebGPU `texture-formats-tier1`. Its backdrop retains the original texture data and uses a half-float copy for filtering. Public-data sessions use QuartzCore's fallback for vector paths on the keyboard. Glass and compositing still use WebGPU.

The updated **Save local log** report retains app faults and signals after newer output pushes them out of the visible console. Check the **Guest incidents** section for the affected process and fault address.

### Hello

I tested the static site in Chromium with the prepared 24B156 disks. iOS returned a [successful installation receipt](Tabphone-ipa-installed.png) in three separate sessions. Each installation took about 3 minutes to 3 minutes 45 seconds. The file transfer took about a second. The browser also rejected an invalid archive and let me try again without rebooting.

An immediate launch request left the phone on the [second Home Screen page with the Hello icon](Tabphone-ipa-icon.png). In the next two sessions I waited about 18 seconds after installation before selecting **Open Hello** and confirmed the [running native iOS app](Tabphone-ipa-open.png). In the last run it appeared in about four seconds. Pressing **Say hello** changed the label to [Hello back!](Tabphone-ipa-tap.png). The sample uses the standard placeholder icon. Several other attempts stalled or timed out before reaching Home. These tests cover one small UIKit app on this Mac.

The original automatic screen checks missed the rendered background color and the label change. I verified the actual screenshots, then replayed the corrected checks against seven captures. The corrected detector passed the replay. A full live session has not been rerun with the final label detector.

## Supported apps

Choose trusted, unencrypted ARM64 device builds you are authorized to run. The importer accepts one regular ZIP archive containing one `Payload/*.app` and a binary or XML `Info.plist`. The current limits are 128 MiB compressed, 384 MiB expanded and 16,000 entries. Use stored or deflated files. Encrypted archives, links, special files and unsafe paths are rejected. Carryseed checks the app executable. Encrypted App Store downloads are unsupported.

## What happens inside the browser

The app worker copies the selected file in chunks to a process in the virtual machine. Python runs inside the existing ARM64 Linux guest. No Python installation is needed on the visitor’s computer. The helper validates the archive, extracts into a private staging directory and submits the completed app to Carryseed's installer. A successful transfer alone cannot enable **Open**. The tab waits for the matching installation receipt, with a 12-minute observation window. If the receipt does not arrive, check iOS before trying again.

The static package uses the 16-worker `fold` build and the normal guest clock. The prepared WebGPU launcher uses the `near` build. Both use the same installer. Use a recent 64-bit desktop Chromium browser with hardware WebGPU, WebAssembly JSPI, shared memory and enough available RAM for the guest, graphics and overlays. Host the unpacked files together over HTTPS or loopback. Apply the isolation headers from `_headers` to every response. See the [hosting guide](Tabphone-website.md#hosting). No public deployment was made.

For reproduction, the source package includes `install-ipa.py`, the worker and UI modules, `hello.m`, `build-hello.sh`, archive checks and a browser test in `unkernel-lab`. The test uses two prepared Carryseed images and an iOS device build of Hello. Use the iPhoneOS SDK on a Mac to rebuild the sample. The supplied test IPA is for this virtual guest.
