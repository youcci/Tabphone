from pathlib import Path
p=Path('Vetro/crates/vetro-machine/src/panel_motion.rs');s=p.read_text()
a=s.index('            (573, 1) =>');b=s.index('                let rect =',a)
s=s[:a]+'''            // The numeric value is followed by equally many velocity
            // components. The caller zeros missing velocities. Use the
            // spare event fields for scalar and position tangents.
            (573, 1) => {
                let alpha = block::<16>(bus,&regs,cpu.x[21])?;
                e[4] = number(&alpha,0);
                e[5] = number(&alpha,8);
            }
            (604, 2) | (84, 4) => {
'''+s[b:]
s=s.replace('                e[4] = scale;', '''                e[4] = scale;
                e[5] = number(&block::<8>(bus, &regs, cpu.x[21].checked_add(128)?)?, 0);''')
p.write_text(s)
p=Path('app/motion.mjs');s=p.read_text()
s=s.replace('    if(!win.full){','''    const speed=background[SCALE].value[1];
    let velocity=[0,0,0,speed,speed,background[OPACITY]?.value[1]??0];
    if(!win.full){''').replace('      if(values[0]<0','''      velocity=[pos[2]/win.width,pos[3]/win.height,0,win[SCALE].value[1],speed,0];
      if(values[0]<0''')
s=s.replace('expanding:win.full,values,origin','expanding:win.full,values,origin,velocity')
p.write_text(s)
p=Path('app/worker.mjs');s=p.read_text().replace('      if(geometry&&!command)send(geometry);', '''      if(geometry&&!command){
        geometry.seconds=Number(machine.guestNs)/1e9;
        send(geometry);
      }''')
p.write_text(s)
p=Path('app/layers.mjs');s=p.read_text()
s=s.replace('export class Layers {','''// Monotone cubic Hermite interpolation. Convert measured derivatives
// from guest seconds to progress along this segment. Clamping both
// tangents prevents a burst of writes from overshooting either sample.
export function interpolate(x,y,v0,v1,dt,t){
  const delta=y-x;
  if(!delta||t===0)return x;
  if(t===1)return y;
  const slope=v=>Math.max(0,Math.min(1.5,v*dt/delta));
  const progress=t*t*(3-2*t)+t*(1-t)*((1-t)*slope(v0)-t*slope(v1));
  return x+delta*progress;
}

export class Layers {''')
s=s.replace('  move({expanding,values,cancel,origin}){','  move({expanding,values,cancel,origin,velocity,seconds}){')
s=s.replace('    this.current=this.target=this.bind=null;', '    this.current=this.target=this.bind=this.velocity=null;\n    this.seconds=undefined;')
s=s.replace('    this.start=this.current;','''    this.start=this.current;
    this.dt=Number.isFinite(seconds-this.seconds)?Math.min(0.125,Math.max(0,seconds-this.seconds)):0;
    this.seconds=seconds;
    this.v0=this.velocity;
    this.velocity=velocity;''')
s=s.replace('    const a=t*t*(3-2*t);\n    const next=this.start.map((x,i)=>x+(this.target[i]-x)*a);','''    const next=this.start.map((x,i)=>interpolate(x,this.target[i],
      this.v0?.[i]??0,this.velocity?.[i]??0,this.dt,t));''')
p.write_text(s)
