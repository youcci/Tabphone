from pathlib import Path
p=Path("app/index.html")
s=p.read_text().replace('<span>3 files attached</span><button','<span>3 files attached</span><label id="compact-label" title="Request a 640 × 1384 display for iPhone images"><input type="checkbox" id="compact">Compact display</label><button').replace('<p>Use desktop Chrome. Keep the tab open.', '<p>For iPhone images, <b>Compact display</b> requests a 640 × 1384 frame to reduce the cost of rendering. Leave it off for the original resolution or a non-phone image.</p>\n <p>Use desktop Chrome. Keep the tab open.')
p.write_text(s)
p=Path('app/ui.css')
s=p.read_text().replace('#attached{margin:18px 0;justify-content:space-between;font-size:14px}', '''#attached{margin:18px 0;justify-content:space-between;font-size:14px;flex-wrap:wrap;gap:8px 16px}
#compact-label{display:flex;align-items:center;font-size:13px;gap:6px;cursor:pointer}
#compact{margin:0;accent-color:var(--signal)}''')
p.write_text(s)
p=Path("app/ui.js")
s=p.read_text().replace("function hint(){","function hint(){\n  $('compact-label').hidden=mode!=='boot';").replace("  modes.forEach(b=>b.disabled=running);","  modes.forEach(b=>b.disabled=running);\n  $('compact').disabled=running;").replace("type:'start',mode,files:", "type:'start',mode,compact:$('compact').checked,files:")
p.write_text(s)
p=Path("app/worker.mjs")
s=p.read_text().replace("let panelReady=false, connected=false;", "let panelReady=false, connected=false, compact=false;")
s=s.replace("mode=data.mode; ram=", "compact=!!data.compact; mode=data.mode; ram=")
s=s.replace("guest(prefix+'--panel-port 27042 --refresh 15 --guest-env", """const display=compact?'--phone-display 640x1384@2 --refresh 10 ':'--refresh 15 ';
    guest(prefix+display+'--panel-port 27042 --guest-env""")
s=s.replace('$(grep MemAvailable /proc/meminfo)"; done)', '$(grep MemAvailable /proc/meminfo)"; ps -eo comm= | grep -Ex "SpringBoard|backboardd|iconservicesage" | xargs echo "[vm] Display processes"; done)')
s=s.replace('  const mips=Math.round', '  const mips=Math.round')
p.write_text(s)
