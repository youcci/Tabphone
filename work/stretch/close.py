from pathlib import Path
src=Path('stretch/preclose')
def new(name,edits):
 p=name+'.mjs'
 s=(src/p).read_text()
 for a,b in edits:
  assert a in s,a
  s=s.replace(a,b,1)
 Path('app',p).write_text(s)
new('motion',[
('this.drag=null;','this.drag=this.closing=null;'),
('this.bridged=true;\n        return;\n      }\n    }','''this.bridged=true;
        // A registered app plane is now baked into this partial surface.
        // Its actual pose, not the endpoint or interpolated pose, is the
        // new source rectangle. Only bridge the first release swap.
        if(this.closing&&!this.closing.rebased&&this.matchesRelease()&&
           Math.abs(scale-this.drag.values[3])<1e-5&&scale<1){
          this.closing.rebased=true;
          return [...a.origin,a.backgroundOrigin];
        }
        return;
      }
    }'''),
('  take(wasm){','''  matchesRelease(){
    const a=this.active,d=this.drag;
    return !!(a&&!a.win.full&&d?.planes&&this.closing&&
      a.win.space===d.space&&a.background.address===d.background&&
      d.planes.has(a.win.address));
  }
  take(wasm){'''),
('if(icon.field!==field)icon.second=field;', '''if(icon.field!==field){
              icon.second=field;
              // On release the same two planes that moved during
              // the drag receive identical square model endpoints.
              const d=this.drag;
              if(!this.closing&&d?.space===space&&d.factor===factor&&
                 d.planes?.has(icon.field)&&d.planes.has(field)&&
                 modifier<d.values[3]&&now-d.at<1000){
                this.closing={values:[x/w,y*factor/this.h,w*factor/this.h,modifier,d.scale,1]};
              }
            }'''),
('this.drag={space,background:field,scale:modifier};','this.drag={space,background:field,scale:modifier,factor};'),
('d.values=[x/w,y/h,1,modifier,d.scale,1];','''d.values=[x/w,y/h,1,modifier,d.scale,1];
            if(!d.planes||!near(d.scaleAtDrag,modifier))d.planes=new Set();
            if(d.planes.size<8)d.planes.add(prev.field).add(field);
            d.at=now;
            d.scaleAtDrag=modifier;'''),
('      const values=this.drag?.values;','''      const release=this.closing;
      const values=release?.values??this.drag?.values;'''),
('      this.previous=values;\n      return {type:\'motion\',expanding:false,drag:true,values,origin:[0.5,0.5,1]};','''      this.previous=values;
      return {type:'motion',expanding:false,drag:!release,release:!!release,values,origin:[0.5,0.5,1]};'''),
('    return {type:\'motion\',expanding:win.full,values,origin,velocity,radius,backgroundOrigin:this.active.backgroundOrigin};','''    if(this.matchesRelease()){
      // The window model is already at its endpoint. Late presentation
      // samples still drive the background, mask radius and swap source.
      values=[...this.closing.values];
      values[4]=s;
      velocity=[0,0,0,0,speed,0,velocity[6]??0];
    }
    return {type:'motion',expanding:win.full,values,origin,velocity,radius,
            backgroundOrigin:this.active.backgroundOrigin};''')
])
new('worker',[("if(message.type==='frame')motion.swap(message);","if(message.type==='frame')message.rebase=motion.swap(message);")])
new('display',[
('    this.layers?.cancel();\n    const previous', '    const previous'),
('    this.last = frame;','''    if(changed||!this.layers?.rebase(frame.rebase))this.layers?.cancel();
    this.last = frame;''')
])
new('layers',[
('    this.borders=this.filter=null;', '    this.borders=this.filter=this.edgeSource=null;'),
('  move({expanding,values,cancel,origin,velocity,seconds,radius,backgroundOrigin,model,drag}){','''  rebase(source){
    if(!source||this.expanding||!this.current||!this.edgeSource)return false;
    this.origin=source;
    // The texture view is stable, but the filtered edges must be
    // regenerated from the newly uploaded IOSurface before drawing.
    this.filter=this.edgeSource;
    return true;
  }
  move({expanding,values,cancel,origin,velocity,seconds,radius,backgroundOrigin,model,drag,release}){'''),
('this.filter=d.device.createBindGroup','this.filter=this.edgeSource=d.device.createBindGroup'),
('    const now=performance.now();\n    const interval', '''    const target=[...values,radius??estimate(values[3])];
    // Attaching the presentation modifiers can repeat the exact model
    // pose. Restarting a spring here would undo its current velocity.
    if(this.target&&target.every((x,i)=>x===this.target[i]))return;
    const now=performance.now();
    const interval'''),
('this.duration=drag?950:model?840:', 'this.duration=drag?950:model?940:release?420:'),
('this.target=[...values,radius??estimate(values[3])];','this.target=target;')
])
