from pathlib import Path
src=Path('app/layers.mjs')
s=Path('stretch/bridgelayers.mjs').read_text().replace('half?.21:54','half ? .21 : 54')
s=s.replace('this.current=this.target=this.bind=this.velocity=null;', 'this.current=this.target=this.bind=this.velocity=this.tracks=null;')
a=s.index('    this.model=!!(model||drag);')
b=s.index('  prepare(encoder)',a)
s=s[:a]+'''    const duration=drag?950:model?940:release?420:Math.min(460,Math.max(260,interval*1.35));
    const dt=Number.isFinite(seconds-this.seconds)?Math.min(0.125,Math.max(0,seconds-this.seconds)):0;
    // Mask, background and window updates arrive separately. Let each
    // property finish on its own timeline. A change to the radius must
    // never bring the window to a halt and restart its spring.
    this.tracks=target.map((to,i)=>{
      if(this.target?.[i]===to)return this.tracks[i];
      const from=this.current[i];
      return from===to?null:{from,started:now,duration,spring:!!(model||drag),
        v0:this.velocity?.[i]??0,v1:velocity?.[i]??0,dt};
    });
    this.started=now;
    this.seconds=seconds;
    this.velocity=velocity;
    this.target=target;
    if(!this.raf)this.raf=requestAnimationFrame(t=>this.tick(t));
  }
  tick(time){
    this.raf=null;
    if(!this.target)return;
    let pending=false;
    const next=this.target.map((to,i)=>{
      const track=this.tracks[i];
      if(!track)return to;
      const {from,started,duration,spring,v0,v1,dt}=track;
      const t=Math.max(0,(time-started)/duration);
      if(t>=1){
        this.tracks[i]=null;
        return to;
      }
      pending=true;
      return spring?from+(to-from)*approach(t):interpolate(from,to,v0,v1,dt,t);
    });
    if(next.some((x,i)=>Math.fround(x)!==Math.fround(this.current[i]))){
      this.current=next;
      this.display.draw();
      if(this.current)this.display.canvas.dataset.layerFrames=++this.frames;
    }
    if(this.target&&pending)this.raf=requestAnimationFrame(t=>this.tick(t));
  }
''' +s[b:]
src.write_text(s)
