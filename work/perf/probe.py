from pathlib import Path
f=Path('latency.mjs')
s=f.read_text()
a=s.index("   const c=document")
s=s[:a]+'''   // Measure handoff, before guest processing. No execution outside the tab.
   const worker=document.getElementById('worker');
   const listener="addEventListener('message',e=>{if(e.data.type==='input')console.log('HANDOFF', e.data.phase??'button', (performance.timeOrigin+performance.now()-e.data.at).toFixed(2))});\\n";
   worker.textContent=btoa(listener+atob(worker.textContent));
   const post=Worker.prototype.postMessage;
   Worker.prototype.postMessage=function(data,...rest){
      if(data.type==='input')data.at=performance.timeOrigin+performance.now();
      return post.call(this,data,...rest);
   };
'''+s[a:]
s=s.replace("if(cmd==='left'||cmd==='right')","""if(cmd==='drag'){
    const y=box.y+box.height*.72;
    const x=i=>box.x+box.width*(.78-.04*i);
    await p.mouse.move(x(0),y);await p.mouse.down();
    for(let i=1;i<=28;i++){await p.mouse.move(x(i<=14?i:28-i),y);await p.waitForTimeout(17)}
    await p.mouse.up();return;
  }
  if(cmd==='left'||cmd==='right')""")
f.write_text(s)
