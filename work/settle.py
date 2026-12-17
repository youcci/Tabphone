from pathlib import Path
p=Path('app/panel.mjs')
s=p.read_text().replace('const count=16;', 'const count=12;').replace("y:.986-.68*i/count,delay:.016","y:.997-.66*i/count,delay:.008").replace('x:.5,y:.306','x:.5,y:.337')
s+="""
// A slow cold boot can let the phone turn its display off before the first
// Lock Screen frame. Wake it once if the only frame so far was the initial
// image. Never override a user action, a resumed phone or a later idle lock.
export class BootWake {
  frames=0;
  wakeAt=null;
  cancelled=false;
  observe(message,sec) {
    if(message.type==='frame' && ++this.frames>1)this.cancelled=true;
    if(message.type==='power'){
      this.wakeAt=!message.on && this.frames===1 ? sec+1 : null;
    }
  }
  due(sec) {
    if(this.cancelled||this.wakeAt===null||sec<this.wakeAt)return false;
    this.cancelled=true;
    return true;
  }
}
"""
p.write_text(s)
p=Path('app/worker.mjs')
s=p.read_text().replace('Panel, PanelInput, swipeUp','Panel, PanelInput, swipeUp, BootWake')
s=s.replace('const events=new PanelInput();','''const events=new PanelInput(),wake=new BootWake();
let interactive=false;
function onDisplay(message,transfer){
  if(!wake.cancelled)wake.observe(message,Number(machine.guestNs)/1e9);
  send(message,transfer);
}''')
s=s.replace('panel=new Panel(send);','panel=new Panel(onDisplay);')
s=s.replace("  if(status.state==='Open')events.pump(socket,sec);","""  if(status.state==='Open'){
    if(wake.due(sec)){
      events.push({key:48,down:true,delay:.08});
      events.push({key:48,down:false});
      log+='[vm] Waking the display after startup.\\n';
    }
    events.pump(socket,sec);
  }""")
s=s.replace("    compact=config.compact;", """    compact=config.compact;
    wake.cancelled=true;
    interactive=config.interactive??(Number(machine.guestNs)/1e9>=50);""")
s=s.replace('if(saved){machine.setSpeed(cpus===1?48:5);await startCores();}', '''if(saved){
    // Give services time to start before their deadlines. For a checkpoint
    // of an already interactive phone, advance animations and timers faster.
    machine.setSpeed(interactive ? (cpus===1?16:5) : (cpus===1?48:26));
    await startCores();
  }''')
s=s.replace('{compact,panelReady,cpus,epoch}', '{compact,panelReady,cpus,epoch,interactive}')
s=s.replace('    if(data.swipe)swipeUp(events);','''    wake.cancelled=true;
    interactive=true;
    if(data.swipe)swipeUp(events);''')
p.write_text(s)
p=Path('app/ui.js')
s=p.read_text().replace("const keys=document.querySelectorAll('[data-key]');","""const keys=document.querySelectorAll('[data-key]');
const power=document.querySelector('[data-key="48"]');""")
s=s.replace("  frame=false;videoOn=true;activePointer=null;", "  frame=false;videoOn=true;activePointer=null;power.textContent='Power';")
s=s.replace("    videoOn=d.on;$('screen')","    videoOn=d.on;power.textContent=videoOn?'Power':'Wake';$('screen')")
s=s.replace("    if(frame)updatePhase(videoOn?'Display connected':'Display asleep');","""    if(frame){
      updatePhase(videoOn?'Display connected':'Display asleep');
      $('hint').textContent=videoOn?'Use Swipe up on the Lock Screen. Gestures can take a minute.':'Press Wake to turn on the display.';
    }""")
s=s.replace("      $('hint').textContent='The display is live. Save a private checkpoint to keep this session.';", """      $('hint').textContent=!videoOn?'Press Wake to turn on the display.':checkpoint?'Running from a private checkpoint. Gestures can take a minute.':'Use Swipe up on the Lock Screen. Save a checkpoint when you reach Home.';""")
s=s.replace("    if(data.","    if(data.")
s=s.replace("  if(phase===0&&activePointer===null)", "  if(!videoOn){if(phase===0)power.click();return;}\n  if(phase===0&&activePointer===null)")
s=s.replace("  const target=vm;\n","  if(!vm||activePointer!==null)return;\n  const target=vm;\n")
p.write_text(s)
p=Path('app/ui.css')
s=p.read_text()+"""
.devices{flex-wrap:wrap;gap:7px}
.devices button{padding:0 10px}
@media (max-width:1070px){.devices{gap:4px;padding-inline:5px}.devices button{padding:0 6px}}
@media (max-width:400px){.devices button{font-size:10px;padding:0 5px}}
"""
p.write_text(s)
p=Path('app/index.html')
s=p.read_text().replace('In four-core mode use the launcher','In multi-core mode use the launcher').replace(' <p>Save a checkpoint once the screen appears.', ' <p>Cold startup can take an hour or more. If the screen goes dark, press <b>Wake</b>. On the Lock Screen use <b>Swipe up</b> once and wait. You can also drag from the very bottom edge. The guest can take a minute to respond.</p>\n <p>Save a checkpoint when you reach Home.')
p.write_text(s)
