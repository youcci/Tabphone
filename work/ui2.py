from pathlib import Path
p=Path('app/index.html')
s=p.read_text().replace('<button class="plain" id="change">Change files</button>', '<button class="plain" id="resumeFile">Load checkpoint</button><button class="plain" id="change">Change files</button>').replace('<button class="plain" id="save">','<button class="plain" id="snapshot" hidden>Save checkpoint</button><button class="plain" id="save">').replace('Experimental · Starts launchd. Reaching the Home Screen can take a long time and may fail.', 'Cold boot can take hours. A local checkpoint resumes the saved system.').replace('<p>Use desktop Chrome.', '<p>After boot, save a checkpoint to resume quickly. Add the .tps file along with the same three unchanged files next time. Checkpoints include private memory and temporary writes. Keep them private and load only ones you made.</p>\n <p>Use desktop Chrome.')
p.write_text(s)
p=Path("app/ui.js");s=p.read_text().replace("let text='', activePointer=null;", "let text='', activePointer=null, checkpoint=null;")
s=s.replace("  'Experimental · Starts launchd. Reaching the Home Screen can take a long time and may fail.';", """  checkpoint?'Ready to resume '+checkpoint.name+'. Only load checkpoints you created.':
  'Cold boot can take hours. A local checkpoint resumes the saved system.';""")
s=s.replace("  $('start').disabled=!ready;", """  $('start').disabled=!ready;
  $('resumeFile').textContent=checkpoint?'Remove checkpoint':'Load checkpoint';
  $('start').lastElementChild.textContent=checkpoint&&mode==='boot'?'Resume':'Start';
  $('compact').disabled=!!checkpoint;
  hint();""")
s=s.replace('    if(!names.includes(file.name))continue;',"""    if(file.name.toLowerCase().endsWith('.tps')){checkpoint=file;found++;append('\\nCheckpoint   '+file.name+'   '+formatBytes(file.size));continue;}
    if(!names.includes(file.name))continue;""")
s=s.replace("$('change').onclick=()=>{sources.clear();", """$('resumeFile').onclick=()=>{if(checkpoint){checkpoint=null;refresh();}else $('picker').click();};
$('change').onclick=()=>{checkpoint=null;sources.clear();""")
s=s.replace('  hint();\n});','  refresh();\n});')
s=s.replace("  $('compact').disabled=running;", """  $('compact').disabled=running||!!checkpoint;
  $('resumeFile').hidden=running||mode!=='boot';
  $('snapshot').hidden=!running||mode!=='boot';
  if(!running)$('snapshot').disabled=false;""")
s=s.replace("  $('start').lastElementChild.textContent='Restart';", "  $('start').lastElementChild.textContent=checkpoint&&mode==='boot'?'Resume':'Restart';")
s=s.replace("  if(d.type==='phase'){","""  if(d.type==='saved'){
    $('snapshot').textContent='Save checkpoint';$('snapshot').disabled=false;
    if(d.error)append('\\n'+d.error+'\\n');
    else {
      const a=document.createElement('a');
      a.href=URL.createObjectURL(d.blob);a.download='Tabphone.tps';a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),60000);
      append('\\n[vm] Private checkpoint prepared · '+formatBytes(d.blob.size)+'\\n');
    }
  } else if(d.type==='phase'){""")
s=s.replace("mode,compact:$('compact').checked,files:", "mode,resume:mode==='boot'?checkpoint:null,compact:$('compact').checked,files:")
s=s.replace("$('pause').onclick", """$('snapshot').onclick=()=>{
  if(!vm)return;
  $('snapshot').disabled=true;$('snapshot').textContent='Saving…';
  vm.postMessage({type:'checkpoint'});
};
$('pause').onclick""")
p.write_text(s)
p=Path("app/ui.css");s=p.read_text().replace('.bar{padding:0 22px;', '.bar{padding:6px 18px;flex-wrap:wrap;')
s+='\n@media (max-width:1070px){.actions{flex-wrap:wrap}.bar{gap:9px}.console .bar strong{font-size:13px}}\n'
p.write_text(s)
p=Path("app/tests.mjs");s=p.read_text().replace('disk.page_write(2n','disk.page_write(0,2n').replace('disk.page_read(2n','disk.page_read(0,2n');p.write_text(s)
