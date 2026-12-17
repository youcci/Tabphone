from pathlib import Path
import subprocess as sp,sys
name,speed,threshold,batch,budget=sys.argv[1:6]
s=Path('app/worker.mjs').read_text()
s=s.replace('  if(saved){\n    // Give services','  if(saved){\n    // Give services').replace('cpus===1?16:5','cpus===1?16:'+speed)
s=s.replace('threshold:192,batch:24','threshold:'+threshold+',batch:'+batch).replace('cpus>1?192:144','cpus>1?'+budget+':144')
s=s.replace('const events=new PanelInput()', '''let engine,profAt=0,frames=0;
const events=new PanelInput()''').replace('if(!wake.cancelled)wake.observe','if(message.type==="frame")frames++;if(!wake.cancelled)wake.observe')
s=s.replace('  machine=new Machine(exports,','  engine=exports.jitEngine;machine=new Machine(exports,')
s=s.replace('  send({type:\'metrics\'', '''  if(now-profAt>=5000){
    const j=machine.jitStats(),p=machine.perf();
    console.log("perf",JSON.stringify({frames,steps,sec:(Number(machine.guestNs)/1e9).toFixed(2),es:engine?.stats,wasmMB:Math.round(engine?.budget/1048576),jit:j?.jitSteps,interp:p.interpSteps,cold:p.interpCold,plain:p.interpPlain,exits:j?.stops,runs:j?.runs,miss:j?.lookCold,evictions:j?.evictions,one:j?.lookOne,cache:j?.jcEvicts,read:disks.bytesRead}));
    profAt=now;
  }
  send({type:'metrics\'''' )
s=s.replace('performance.now()+64','performance.now()+6').replace('machine.run(1_000_000)','machine.run(200000)')
if len(sys.argv)>6:exec(Path('perf/'+sys.argv[6]+'.py').read_text())
p=Path('app/variant.mjs')
b=Path('app/vbuild.mjs')
try:
 p.write_text(s)
 b.write_text(Path('app/build.mjs').read_text().replace("'worker.mjs'","'variant.mjs'"))
 sp.run(['node',str(b),'../perf/'+name+'.html'],check=True)
finally:
 p.unlink(missing_ok=True)
 b.unlink(missing_ok=True)
