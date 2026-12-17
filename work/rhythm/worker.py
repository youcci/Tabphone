from pathlib import Path
src=Path('rhythm/from-worker.mjs').read_text()
k=src.index("    guest('(while sleep 5;")
end=src.index('    const display=',k)
src=src[:k]+'''    // A shell loop here becomes part of every saved VM. Use one process
    // snapshot per startup pass and stop once the display services have
    // their priority, even if a guest never produces a user gesture.
    guest(`( remaining=36; while [ "$remaining" -gt 0 ] && sleep 5; do remaining=$((remaining-1)); pending=$(ps -eo pid=,ni=,comm= | awk '$1 ~ /^[0-9]+$/ && $3 ~ /^(SpringBoard|backboardd|runningboardd|iconservicesage|lsd|containermanage|cfprefsd|notifyd|logd|launchd)$/ {if ($2==0) print $1; if ($2<0) ready[$3]=1} END {if (ready["SpringBoard"] && ready["backboardd"]) exit 1}'); ready=$?; if [ -n "$pending" ]; then renice -n -5 -p $pending >/dev/null 2>&1; fi; if [ "$ready" = 1 ]; then break; fi; done; echo "[vm] Startup priority scan finished." ) &`);
''' +src[end:]
src=src.replace('const bootSpeed=()=>cpus===1?48:16;', '''const bootSpeed=()=>cpus===1?48:16;
const inputSpeed=()=>cpus===1?16:4;
let switchingClock=false;''')
src=src.replace('interactive ? (cpus===1?16:4) : bootSpeed()', 'interactive ? inputSpeed() : bootSpeed()')
src=src.replace('    if(!socket||paused||finished||transitioning)return;', '''    if(!socket||paused||finished||(transitioning&&!switchingClock))return;''')
src=src.replace('    interactive=true;\n    if(data.swipe)', '''    const begin=!interactive;
    interactive=true;
    if(data.swipe)''')
src=src.replace('    // Hand the first packet to the socket before running more guest code.', '''    // A cold boot uses a slower virtual clock so services meet their
    // startup deadlines. Apply the same rate as a resumed phone at the
    // first input. setSpeed needs stopped cores. Buffer the rest of the
    // stroke until the workers are back, preserving guest-time spacing.
    if(switchingClock)return;
    if(begin&&machine.speed!==inputSpeed()){
      switchingClock=true;
      changes=changes.then(()=>exclusive(()=>{
        if(!machine.setSpeed(inputSpeed()))throw Error('Could not switch the guest clock');
        jitOptions={threshold:96,batch:24};
        log+='[vm] Switched to the interactive clock.\\n';
      })).finally(()=>{switchingClock=false;});
      return;
    }
    // Hand the first packet to the socket before running more guest code.''')
Path('app/worker.mjs').write_text(src)
