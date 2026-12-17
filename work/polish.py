from pathlib import Path
p=Path("app/index.html");s=p.read_text()
s=s.replace('Quit Carryseed, then add its three files. Changes stay in this tab until you stop the machine.', 'Quit Carryseed and load its three files. Add a private .tps checkpoint to resume a saved session.').replace('<input type="checkbox" id="compact">','<input type="checkbox" id="compact" checked>')
s=s.replace('<a href="Tabphone-source.zip"', '<a id="source" href="Tabphone-source.zip"')
s=s.replace('On this Mac, run <b>Open Tabphone.command</b> and drag the three shortcuts from Finder into the drop area.', 'On this Mac, run <b>Open Tabphone.command</b> for up to four CPU cores. Drag all the shortcuts from Finder into the drop area. Run the launcher again to reopen this page.')
s=s.replace('For iPhone images, <b>Compact display</b> requests','For iPhone images, <b>Compact display</b> requests')
s=s.replace('After boot, save a checkpoint to resume quickly.', 'Save a checkpoint once the screen appears. In four-core mode use the launcher to reopen it.')
s=s.replace('Use desktop Chrome. Keep the tab open.', 'Use desktop Chrome. The launcher serves only the HTML on this Mac, then exits. Opening the HTML directly runs one core. Keep the tab open.')
s=s.replace('Modified Vetro ·', 'Source and licenses are in Tabphone-source.zip beside this HTML file. Modified Vetro ·')
p.write_text(s)
p=Path('app/ui.js');s=p.read_text()
s=s.replace("const names=", """if(location.protocol!=='file:'){
  const source=$('source');
  source.removeAttribute('download');
  source.href='#guide';
  source.onclick=e=>{e.preventDefault();$('guide').showModal();};
}
const names=""")
s=s.replace("  $('resumeFile').hidden=mode!=='boot';","  $('resumeFile').hidden=!!vm||mode!=='boot';")
s=s.replace("  'Cold boot can take hours. A local checkpoint resumes the saved system.';", """  self.crossOriginIsolated?'Cold boot can take hours. Save a checkpoint to resume in seconds.':
  'One core · For parallel execution, open with the Mac launcher.';""")
s=s.replace("  if(!running)$('snapshot').disabled=false;", """  if(!running)$('snapshot').textContent='Save checkpoint';
  $('snapshot').disabled=!running||!frame||saving;""")
s=s.replace("let text='', activePointer=null, checkpoint=null;", "let text='', activePointer=null, checkpoint=null, saving=false;")
s=s.replace("vm=null; paused=false; resetScreen();", "vm=null; paused=false; saving=false; resetScreen();")
s=s.replace("    $('snapshot').textContent='Save checkpoint';", "    saving=false;$('snapshot').textContent='Save checkpoint';")
s=s.replace("  $('snapshot').disabled=true;", "  saving=true;$('snapshot').disabled=true;")
s=s.replace("    $('cores').value=String(d.cpus);$('compact').checked=d.compact;", """    $('cores').value=String(d.cpus);$('compact').checked=d.compact;
    if(mode==='boot')$('hint').textContent=d.cpus+' '+(d.cpus===1?'core':'cores')+' · '+(checkpoint?'Resuming from local memory and disk state.':'Cold boot can take hours. Save a checkpoint once the screen appears.');""")
s=s.replace("      controls();\n    }\n    c.getContext", """      $('hint').textContent='The display is live. Save a private checkpoint to keep this session.';
      controls();
    }
    c.getContext""")
s=s.replace("  mode=i?'tools':'boot';", "  mode=i?'tools':'boot';")
s=s.replace("  $('start').disabled=!ready;", "  $('start').disabled=!ready;")
p.write_text(s)
p=Path('app/ui.css');s=p.read_text(); s+="""
#cores-label{display:flex;align-items:center;gap:7px;font-size:13px}
#cores{font:13px var(--mono);background:var(--paper);color:inherit;border:1px solid var(--line);border-radius:6px;padding:4px 5px}
#attached .plain{color:#3a5146;text-decoration:underline;text-underline-offset:3px}
#snapshot:disabled{opacity:.55}
#snapshot{color:#a7e8b3}
dialog{max-height:85dvh;overflow:auto}
""";p.write_text(s)
p=Path("make-source.sh");s=p.read_text().replace('jit-engine,page-disk','jit-engine,page-disk,lazy,core-worker').replace('cp Vetro/rust-toolchain.toml', 'mkdir -p "$dest/Vetro/tools"\ncp Vetro/tools/wasm-threads.sh "$dest/Vetro/tools/"\ncp Vetro/rust-toolchain.toml')
p.write_text(s)
p=Path("build.sh");s=p.read_text().replace('    cargo test --locked', '    sh tools/wasm-threads.sh\n    cargo test --locked');p.write_text(s)
