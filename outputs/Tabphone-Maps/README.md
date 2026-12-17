# Tabphone Internet with Apple Maps

Run iOS in a normal desktop Chromium tab with outbound internet access for the entire guest. The app installer accepts trusted, unencrypted ARM64 IPAs up to 128 MiB. The package does not include Apple software, your disks or your apps.

## Start a session

1. On the prepared Mac, double-click **Open Tabphone Internet.command**. From a terminal on another machine, run `node start.cjs` in the extracted folder and open the printed URL in a recent 64-bit Chromium browser. The machine hosting this version needs Node.js 22 or later. I tested with Node.js 24 and Chromium 160 on Apple silicon.
2. Keep the terminal open. The URL is private to this server run. The server listens on this computer only. No Chrome flags, extension or Isolated Web App installation are required.
3. Choose `rootfs.img` and `data.img` from your prepared Carryseed installation. Check **Internet access for all apps** before **Start**. The checkbox starts off. Only enable it for apps and guest data you trust.
4. Keep the tab visible. When the Lock Screen shows the date, click **Swipe up**. Press **Power** if the screen sleeps. The browser needs hardware WebGPU, WebAssembly JSPI, shared memory and several GiB of free RAM.
5. Click **Install IPA** and choose the original file. Registration can take several minutes. Wait for the confirmation and the icon before opening the app. Your input files stay on your machine.
6. Stop the session or close the tab to discard the guest changes. Use Control-C in the terminal to shut down the relay. Each launch creates a new private URL.

## Apple Maps

Enable the internet checkbox before booting. Open Maps and wait for the first 2D tiles to load. You can dismiss the location and notification prompts and explore by dragging or double-clicking. Rendering uses iOS VectorKit and the browser's WebGPU device. The guest has no live GPS feed. Satellite imagery, 3D views and turn-by-turn navigation are unverified.

## What connects to the internet

The tab runs the ARM64 emulator, iOS, app installation and WebGPU rendering. The website sends outbound TCP streams and UDP datagrams through one private WebSocket. The relay resolves names and contacts public IPv4 destinations. Your guest apps still handle TLS, cookies, logins and certificate checks. Networking does not rewrite app URLs, JavaScript, the Info.plist or app transport settings. Carryseed may sign unsigned binaries inside its disposable guest during a normal installation.

Internet access applies to the whole guest, including iOS background services. Apps can transmit data they can access. The relay sees destination names, ports and unencrypted traffic. The page shows overall connection attempts and received bytes. Those counters do not report the success of individual HTTPS requests.

## Limits

Local network access, inbound port forwarding, IPv6-only destinations, raw IP and multicast discovery are unavailable. A failed connection may appear as a reset. Some apps need unsupported graphics, Apple services, push notifications, hardware or device verification. Maps, Weather and other services may be incomplete even with the internet enabled. This is a development build. Use test data and avoid sensitive accounts.

Keep the private URL to yourself. Do not expose this loopback server to the internet. Moving to a shared public website would require authenticated sessions, a secure WebSocket endpoint and server-side access controls.

The matching source and build instructions are in **Tabphone-Maps-source.zip** under `Tabphone/unkernel-lab`. Runtime notices are in `browser/NOTICES.txt` and `RELAY-LICENSES.txt`.
