from pathlib import Path
p=Path('app/worker.mjs')
s=p.read_text()
s=s.replace("const jitOptions={threshold:192,batch:24};","""// The full boot needs the kernel and common frameworks translated early.
// A restore can limit cold compilation while background services wake up.
let jitOptions;
const bootSpeed=()=>cpus===1?48:16;""")
s=s.replace('if(!machine.parallel)machine.setSpeed(cpus===1?48:26);','if(!machine.parallel)machine.setSpeed(bootSpeed());')
s=s.replace('  cpus=saved?.cpus??data.cpus;', '''  cpus=saved?.cpus??data.cpus;
  jitOptions=saved||cpus===1 ? {threshold:192,batch:24} : {threshold:64,batch:48};''')
s=s.replace("    interactive=config.interactive??(Number(machine.guestNs)/1e9>=50);", """    // Early TAB2 saves predate the interactive marker.
    interactive=config.interactive??(config.panelReady&&Number(machine.guestNs)/1e9>=50);""")
s=s.replace("machine.setSpeed(interactive ? (cpus===1?16:5) : (cpus===1?48:26));", "machine.setSpeed(interactive ? (cpus===1?16:5) : bootSpeed());")
s=s.replace("    try{\n      if(!live)", "      try{\n        if(!live)")
s=s.replace("      if(socket){socket.release();socket=null;connected=false;events.clear();}\n      const blob=", "        if(socket){socket.release();socket=null;connected=false;events.clear();}\n        const blob=")
s=s.replace("      send({type:'saved',blob});\n    }catch(error){send({type:'saved',error:String(error)});}\n    lastTime", "        send({type:'saved',blob});\n      }catch(error){send({type:'saved',error:String(error)});}\n      lastTime")
p.write_text(s)
for file in ['app/index.html','app/ui.js']:
 p=Path(file)
 p.write_text(p.read_text().replace('can take a minute', 'can take several minutes'))
p=Path('README.md')
s=p.read_text().replace('The buttons below it send Home and Power. Responses can take a long time.', 'If the display is asleep, press **Wake**. On the Lock Screen, press **Swipe up** once. It sends a timed touch from the very bottom of the glass. The Home and Power keys send separate hardware events. Responses can take several minutes.')
s=s.replace("These are elapsed times on one machine.", '''Both tuning runs reached the Lock Screen. After waking and swiping up, the continuous four-core cold run reached the first Home Screen in about 44 minutes, including manual checks and saves. A fresh browser restored the first 1.6 GiB Home Screen checkpoint in about nine seconds. Some icons were still loading at that point. On a separate Lock Screen checkpoint the Swipe up control took about two minutes to show the grid under load. These are elapsed times on one machine.''')
s=s.replace('The stress test exercised 576 MiB of private writes.', 'The stress test exercised 576 MiB of private writes. The live guest exceeded that amount and kept running.')
s=s.replace('The saved core count, display settings and guest clock resume with the system.', 'The saved core count, display settings and guest clock resume with the system. An interactive checkpoint uses fewer instructions per tick to advance UI timers sooner. Cold boot attempts a single wake if the display sleeps before the second frame. It leaves later idle locks and manual actions to you.')
p.write_text(s)
