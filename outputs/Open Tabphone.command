#!/bin/zsh
# Tabphone · AGPL-3.0-only
# A loopback-only, one-page response enables parallel Wasm in Chrome.
# Files selected in the browser never pass through the listener.
set -eu
umask 077
here="${0:A:h}"
assets="/Applications/Carryseed.app/Contents/Resources/vm"
disk="$HOME/Library/Application Support/Carryseed/data.img"
for file in "$here/Tabphone.html" "$assets/Image" "$assets/rootfs.img" "$disk"; do
  if [[ ! -r "$file" ]]; then
    print -r -- "Missing file  $file"
    print -r -- "Keep this launcher beside Tabphone.html and finish Carryseed setup first."
    exit 1
  fi
done
if /usr/sbin/lsof -t "$disk" 2>/dev/null | /usr/bin/grep -q .; then
  print -r -- "The disk is open. Quit Carryseed before starting a new session."
fi
links="$(/usr/bin/mktemp -d "${TMPDIR:-/tmp}/Tabphone.XXXXXXXX")"
/bin/ln -s "$assets/Image" "$links/Image"
/bin/ln -s "$assets/rootfs.img" "$links/rootfs.img"
/bin/ln -s "$disk" "$links/data.img"
# Optional private checkpoint beside the portable app or in this workspace.
for checkpoint in "$here/Tabphone.tps" "$here/../work/checkpoints/NativeDisplay.tps" "$here/../work/checkpoints/Settled.tps" "$here/../work/checkpoints/Interactive.tps" "$here/../work/checkpoints/Tabphone.tps"; do
  if [[ -r "$checkpoint" ]]; then
    /bin/ln -s "$checkpoint" "$links/Tabphone.tps"
    break
  fi
done
if [[ "${1:-}" == '--check' ]]; then
  print -r -- "$links"
  exit 0
fi
if [[ "${1:-}" != '--serve-test' ]]; then
  print -r -- "Drag the shortcuts from Finder into Tabphone and press Start or Resume."
  print -r -- "You can delete the temporary folder after closing the tab."
  /usr/bin/open "$links"
fi
if [[ "${1:-}" != '--single' ]] && command -v python3 >/dev/null 2>&1; then
  if python3 -I - "$here/Tabphone.html" "${1:-}" <<'PY'
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import secrets, subprocess, sys, time
payload = Path(sys.argv[1]).read_bytes()
route = '/' + secrets.token_urlsafe(18) + '/Tabphone.html'
class Page(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass
    def do_GET(self):
        if self.path != route or self.headers.get('Host') != host:
            self.send_error(404)
            return
        self.send_response(200)
        for k,v in [
            ('Content-Type', 'text/html; charset=utf-8'),
            ('Cache-Control', 'no-store'),
            ('Cross-Origin-Opener-Policy', 'same-origin'),
            ('Cross-Origin-Embedder-Policy', 'require-corp'),
            ('Cross-Origin-Resource-Policy', 'same-origin'),
            ('Referrer-Policy', 'no-referrer'),
            ('Content-Length', str(len(payload)))]:
            self.send_header(k,v)
        self.end_headers()
        self.wfile.write(payload)
        self.server.served=True
    def setup(self):
        super().setup()
        self.connection.settimeout(8)
with HTTPServer(('127.0.0.1',0),Page) as server:
    server.timeout=2
    server.served=False
    host='127.0.0.1:%d'%server.server_port
    url='http://'+host+route
    if sys.argv[2]=='--serve-test':
        print(url,flush=True)
    else:
        subprocess.run(['/usr/bin/open','-a','Google Chrome',url],check=True)
    until=time.monotonic()+60
    while not server.served and time.monotonic()<until:
        server.handle_request()
    if not server.served:
        sys.exit(1)
PY
  then
    exit 0
  fi
fi
print -r -- "Opening in single-core mode."
/usr/bin/open -a "Google Chrome" "$here/Tabphone.html" || /usr/bin/open "$here/Tabphone.html"
