from pathlib import Path
src=Path('rhythm/initial-layers.mjs').read_text()
a=src.index('// Normalize the step')
b=src.index('// Check a proposed source')
src=src[:a]+'''// Keep the initial response near a 120 ms time constant. Settle the
// last few percent over the interval before the next guest update.
// A live swap or a new target always takes precedence.
export function approach(t,rate=8){
  if(t<=0||t>=1)return t<=0?0:1;
  return (1-(1+rate*t)*Math.exp(-rate*t))/(1-(1+rate)*Math.exp(-rate));
}
'''+src[b:]
src=src.replace('    this.seconds=undefined;', '    this.samples=null;')
a=src.index('    const interval=this.target?')
b=src.index('    this.target=target;',a)
src=src[:a]+'''    // Geometry and mask writes often arrive in separate packets a few
    // ms apart. Measure each property's own cadence. A radius update
    // does not change the duration, velocity or guest time of a scale.
    this.samples??=[];
    this.tracks=target.map((to,i)=>{
      if(this.target?.[i]===to)return this.tracks[i];
      const prev=this.samples[i];
      const interval=prev?now-prev.at:260;
      const dt=Number.isFinite(seconds-prev?.seconds)?
        Math.min(0.125,Math.max(0,seconds-prev.seconds)):0;
      const duration=drag||model?1180:release?480:Math.min(480,Math.max(280,interval*1.35));
      const from=this.current[i];
      const v1=velocity?.[i]??0;
      this.samples[i]={at:now,seconds,velocity:v1};
      return from===to?null:{from,started:now,duration,spring:!!(model||drag),
        v0:prev?.velocity??0,v1,dt};
    });
''' +src[b:]
src=src.replace('this.bind=this.velocity=this.tracks=null','this.bind=this.tracks=null').replace('approach(t):interpolate','approach(t,10):interpolate')
Path('app/layers.mjs').write_text(src)
p=Path('app/check-display.mjs')
s=Path('rhythm/first-display.mjs').read_text().replace('    display.layers.move(geometry);','''    display.layers.move({...geometry,seconds:0,velocity:[0,0,0,-0.5]});''',1)
s=s.replace('    layers.move({...geometry,radius:.05});\n    return !!scale&&scale===layers.tracks[3]&&layers.tracks[6].started>scale.started;', '''    layers.move({...geometry,radius:.05,seconds:.085});
    const unchanged=!!scale&&scale===layers.tracks[3]&&layers.tracks[6].started>scale.started;
    layers.move({...geometry,radius:.05,seconds:.1,values:[.35,.4,.75,.32,.94,1]});
    const next=layers.tracks[3];
    return unchanged&&next.v0===-.5&&next.dt===.1;''')
p.write_text(s)
p=Path('app/tests.mjs')
s=Path('rhythm/tint-tests.mjs').read_text().replace('  assert.ok(approach(.25)>.5);','''  assert.ok(approach(.25)>.5);
  // A longer tail must not slow down the first visible motion.
  for(const ms of [16,100,200,400]){
    assert.ok(Math.abs(approach(ms/1180,10)-approach(ms/950))<.005);
  }
  assert.ok(approach(1000/1180,10)<1);
  assert.equal(approach(1,10),1);''')
p.write_text(s)
