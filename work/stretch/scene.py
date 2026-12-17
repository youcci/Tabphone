from pathlib import Path
src=Path('app/motion.mjs')
s=Path('stretch/from-app/motion.mjs').read_text()
s=s.replace('    this.changed=-Infinity;', '    this.changed=-Infinity;\n    this.icon=this.opening=null;')
s=s.replace('        this.drag=null;', '        this.icon=this.opening=null;\n        this.drag=null;')
a=s.index('        if(factor<1')
b=s.index('        }else if(this.drag?',a)
s=s[:a]+'''        if(factor<1||factor>4||!near(factor*w,this.w))continue;
        // The same square model is installed on the icon and its
        // mask before the presentation modifiers attach. Require a
        // second distinct plane, one address space and one live swap.
        if(near(w,h)&&modifier>0&&modifier<0.5&&x>0&&x<w&&y>0&&factor*y<this.h){
          const icon=this.icon;
          if(icon&&icon.space===space&&icon.factor===factor&&now-icon.at<300&&
             near(icon.x,x)&&near(icon.y,y)&&Math.abs(icon.scale-modifier)<1e-6){
            if(icon.field!==field)icon.second=field;
          }else{
            this.icon={field,space,factor,x,y,scale:modifier,at:now};
          }
          continue;
        }
        if(!near(factor*h,this.h)||!near(2*x,w))continue;
        if(Math.abs(modifier-0.88)<1e-6&&near(2*y,h)){
          const icon=this.icon;
          // A closing gesture sends these in the opposite order.
          // Never promote its small final rectangle to a new launch.
          if(!this.drag?.values&&!this.opening&&icon?.space===space&&icon.factor===factor&&
             icon.second&&field!==icon.field&&field!==icon.second&&now-icon.at<950){
            this.opening={space,background:field,scale:modifier,at:now};
          }
          if(this.drag?.space!==space||this.drag.background!==field)
            this.drag={space,background:field,scale:modifier};
'''+s[b:]
s=s.replace('    if(!this.active){\n      const values=this.drag?.values;', '''    if(!this.active){
      const o=this.opening;
      if(o&&!o.sent&&!this.drag?.values){
        o.sent=true;
        return {type:'motion',expanding:true,model:true,values:[0.5,0.5,1,o.scale,o.scale,1],
                origin:[0.5,0.5,1]};
      }
      const values=this.drag?.values;''')
s=s.replace("return {type:'motion',expanding:false,values,origin:[0.5,0.5,1]};","return {type:'motion',expanding:false,drag:true,values,origin:[0.5,0.5,1]};")
s=s.replace('    const speed=background[SCALE].value[1];','''    // If the pending background is confirmed by attachment of the
    // very same layer, finish the observed model transition even if
    // the emulated display server is still sending its first samples.
    const o=this.opening;
    if(win.full&&o?.space===win.space&&background.address===o.background&&now-o.at<2000){
      values[3]=values[4]=Math.min(o.scale,s);
    }
    const speed=background[SCALE].value[1];''')
src.write_text(s)
src=Path('app/layers.mjs')
s=Path('stretch/from-app/layers.mjs').read_text()
s=s.replace('export class Layers {','''// Normalize the step response of a critically damped spring to the
// sample lifetime. A drag can arrive well before its release transaction.
// The first half of the distance is covered in about 150 ms. Retarget
// in flight from the visible pose on the very next real sample.
export function approach(t){
  if(t<=0||t>=1)return t<=0?0:1;
  return (1-(1+8*t)*Math.exp(-8*t))/(1-9*Math.exp(-8));
}

export class Layers {''')
s=s.replace('move({expanding,values,cancel,origin,velocity,seconds,radius,backgroundOrigin})','move({expanding,values,cancel,origin,velocity,seconds,radius,backgroundOrigin,model,drag})')
s=s.replace('    const estimate=s=>','''    if(this.current&&this.expanding!==expanding)this.cancel();
    const estimate=s=>''')
s=s.replace('      this.origin=[...origin,exposed?backgroundOrigin:0];','''      this.expanding=expanding;
      this.origin=[...origin,exposed?backgroundOrigin:0];''')
s=s.replace('    const interval=this.target?now-this.started:260;\n    this.duration=Math.min(360,Math.max(120,interval));','''    const interval=this.target?now-this.started:260;
    this.model=!!(model||drag);
    this.duration=drag?950:model?840:Math.min(460,Math.max(260,interval*1.35));''')
s=s.replace('    const next=this.start.map((x,i)=>interpolate(x,this.target[i],','''    const next=this.start.map((x,i)=>this.model?x+(this.target[i]-x)*approach(t):interpolate(x,this.target[i],''')
s=s.replace('      this.current=next;', '      this.current=t===1?this.target:next;')
src.write_text(s)
