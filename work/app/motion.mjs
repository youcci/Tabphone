// Presentation modifier writes can arrive before attachment. Pair them in
// one address space with a bounded lifetime. Only normalized geometry leaves
// this worker. In particular, a pointer or a touch is never a transition.
const BOUNDS=84, RADIUS=166, OPACITY=573, POSITION=604, SCALE=753;
const near=(x,y)=>Math.abs(x-y)<0.02;
export class Motion {
  constructor(){this.reset();}
  reset(){
    this.modifiers=new Map();
    this.layers=new Map();
    this.active=null;
    this.changed=-Infinity;
    this.icon=this.opening=null;
    this.bridged=false;
    this.drag=this.closing=null;
    this.previous=null;
    this.w=this.h=0;
  }
  swap(frame,now=performance.now()){
    // The raster thread can commit a surface in the middle of a batch
    // of writes on another core. Preserve one recent, incomplete batch
    // across that boundary. For a confirmed release, the display can
    // verify the last drag pose against the incoming texture.
    const same=frame.command==='SwapEnd'&&frame.w===this.w&&frame.h===this.h&&!this.bridged;
    const a=this.active,d=this.drag,c=this.closing;
    if(same){
      // The first drag surface may precede the release or attachment.
      // Keep at most one such swap, and only with a recent pair of
      // matching planes. The renderer verifies the projected pixels.
      if(!a&&!c&&d?.planes&&now-d.at<1000&&this.previous?.every((x,j)=>x===d.values[j])){
        const [x,y,,scale,background]=d.values;
        this.bridged=true;
        return [x,y,scale,background];
      }
    }
    if(same&&now-this.changed<350){
      if(c&&d?.values&&now-c.at<1400&&c.swaps<2&&
         (!a||this.matchesRelease())){
        const [x,y,,scale,background]=d.values;
        if(scale>0.15&&scale<1){
          // The raster thread is often still publishing the drag while
          // modifiers on another core already describe a later pose.
          // An unconfirmed proposal always falls back to the real swap.
          c.swaps++;
          this.bridged=true;
          if(a){
            a.origin=[x,y,scale];
            a.backgroundOrigin=background;
          }
          return [x,y,scale,background];
        }
      }
      if(!a&&this.layers.size){
        this.icon=this.opening=null;
        this.drag=this.closing=null;
        this.previous=null;
        this.bridged=true;
        return;
      }
      // A paired release must use a verified drag surface. Once the
      // proposal expires, the last presentation pose is no evidence
      // that the new swap contains this app. Retire the bindings.
      if(a&&!a.win.full&&!this.matchesRelease()&&this.previous&&this.previous[3]>0.1&&a.win[SCALE]&&
         a.win[POSITION]&&a.win[BOUNDS]&&a.background[SCALE]){
        const [x,y,,scale]=this.previous;
        a.origin=[x,y,scale];
        a.backgroundOrigin=this.previous[4];
        this.bridged=true;
        return;
      }
    }
    this.reset();
    if(frame.command==='SwapEnd'){
      this.w=frame.w;this.h=frame.h;
    }
  }
  matchesRelease(){
    const a=this.active,d=this.drag;
    return !!(a&&!a.win.full&&d?.planes&&this.closing&&
      a.win.space===d.space&&a.background.address===d.background&&
      d.planes.has(a.win.address));
  }
  take(wasm){
    const packet=wasm.vetro_motion_take();
    if(!packet)return;
    const at=Number(BigInt.asUintN(32,packet>>32n)), count=Number(packet&0xffffffffn);
    if(!at||count>512){this.reset();return;}
    return this.consume(new Float64Array(wasm.memory.buffer,at,count*8));
  }
  consume(events,now=performance.now()){
    if(!this.w)return;
    if(now-this.changed>1000&&this.changed!==-Infinity){
      const {w,h}=this;
      this.reset();
      this.w=w;this.h=h;
    }
    this.changed=now;
    for(let i=0;i<events.length;i+=8){
      const [kind,space,modifier,field,x,y,w,h]=events.subarray(i,i+8);
      if(!kind||this.modifiers.size>=1024||this.layers.size>=256){
        this.reset();return {type:'motion',cancel:true};
      }
      if(kind===4){
        // A live drag can precede the modifier transaction. Look for
        // the centered background plus two synchronized window planes.
        // Each candidate lasts at most one display swap.
        if(this.active)continue;
        const factor=Math.round(this.w/w);
        if(factor<1||factor>4||!near(factor*w,this.w))continue;
        // The same square model is installed on the icon and its
        // mask before the presentation modifiers attach. Require a
        // second distinct plane, one address space and one live swap.
        if(near(w,h)&&modifier>0&&modifier<0.5&&x>0&&x<w&&y>0&&factor*y<this.h){
          const icon=this.icon;
          if(icon&&icon.space===space&&icon.factor===factor&&now-icon.at<300&&
             near(icon.x,x)&&near(icon.y,y)&&Math.abs(icon.scale-modifier)<1e-6){
            if(icon.field!==field){
              icon.second=field;
              // On release the same two planes that moved during
              // the drag receive identical square model endpoints.
              const d=this.drag;
              if(!this.closing&&d?.space===space&&d.factor===factor&&
                 d.planes?.has(icon.field)&&d.planes.has(field)&&
                 modifier<d.values[3]&&now-d.at<1000){
                // Both window planes received a new release endpoint.
                // A swap already used by the drag does not consume it.
                this.bridged=false;
                this.closing={at:now,swaps:0,values:[x/w,y*factor/this.h,w*factor/this.h,modifier,d.scale,1]};
              }
            }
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
            this.opening={space,background:field,scale:modifier};
          }
          if(this.drag?.space!==space||this.drag.background!==field){
            this.closing=null;
            this.drag={space,background:field,scale:modifier,factor};
          }
        }else if(this.drag?.space===space&&this.drag.background!==field&&
          modifier>0.15&&modifier<1&&y>0&&2*y<h){
          const d=this.drag,prev=d.window;
          if(prev&&prev.field!==field&&Math.abs(prev.scale-modifier)<1e-6&&near(prev.y,y)){
            if(!d.planes||Math.abs(d.values[3]-modifier)>1e-6||!near(d.values[1]*h,y)){
              this.closing=null;
              d.planes=new Set();
            }
            d.values=[x/w,y/h,1,modifier,d.scale,1];
            if(d.planes.size<8)d.planes.add(prev.field).add(field);
            d.at=now;
          }
          d.window={field,scale:modifier,y};
        }
        continue;
      }
      const id=space+'/'+modifier;
      if(kind===2){
        const m=this.modifiers.get(id);
        if(m?.layer?.address===field){
          this.modifiers.delete(id);
          if(m.layer[m.key]===m)delete m.layer[m.key];
        }
        continue;
      }
      if(kind===1){
        const m=this.modifiers.get(id);
        if(!m||m.layer)continue;
        // Limit this bridge to phone-sized containers in portrait, with
        // a square icon endpoint or a centered full-screen endpoint.
        const factor=Math.round(this.w/w);
        if(factor<1||factor>4||!near(factor*w,this.w))continue;
        const height=this.h/factor;
        const full=near(height,h)&&near(2*x,w)&&near(2*y,h);
        if(!full&&!near(w,h))continue;
        const k=space+'/'+field;
        let layer=this.layers.get(k);
        if(!layer){
          layer={space,address:field,full,width:w,height};
          this.layers.set(k,layer);
        }
        m.layer=layer;
        layer[m.key]=m;
      }else if(kind===3){
        const m=this.modifiers.get(id)||{key:field};
        if(m.key!==field)continue;
        m.value=[x,y,w,h];
        this.modifiers.set(id,m);
      }
    }
    if(this.bridged&&this.active&&!this.active.win[SCALE]){
      // A late detach can follow an intermediate surface. Retire the
      // earlier model too, or the pre-attachment path below will replay
      // the drag or release and move the background backwards.
      this.icon=this.opening=null;
      this.drag=this.closing=null;
      this.active=null;
      this.previous=null;
    }
    if(!this.active){
      for(const win of this.layers.values()){
        const rect=win[BOUNDS]?.value;
        const scale=win[SCALE]?.value[0];
        if(!win[POSITION]||!rect||!near(rect[2],win.width))continue;
        // A release can start at any scale, depending on how much of
        // the finger trajectory the guest has already presented.
        if(win.full?!(scale>0&&scale<0.5):!(scale>0&&scale<=1.01))continue;
        if(!near(rect[3],win.full?win.width:win.height))continue;
        for(const background of this.layers.values()){
          if(background.space!==win.space||!background.full||background[POSITION]||background[BOUNDS])continue;
          if(!near(background[SCALE]?.value[0],win.full?1:0.88))continue;
          const pos=win[POSITION].value;
          const origin=win.full?[0.5,0.5,1]:[pos[0]/win.width,pos[1]/win.height,scale];
          if(!origin.every(Number.isFinite)||origin[0]<0||origin[0]>1||origin[1]<0||origin[1]>1)continue;
          this.active={win,background,origin,alpha:1,backgroundOrigin:win.full?0:background[SCALE].value[0]};
          if(this.matchesRelease()){
            if(Math.abs(scale-this.drag.values[3])>1e-5)this.closing=null;
          }
          break;
        }
        if(this.active)break;
      }
    }
    if(!this.active){
      const o=this.opening;
      if(o&&!o.sent&&!this.drag?.values){
        o.sent=true;
        return {type:'motion',expanding:true,model:true,values:[0.5,0.5,1,o.scale,o.scale,1],
                origin:[0.5,0.5,1]};
      }
      const release=this.closing;
      const values=release?.values??this.drag?.values;
      if(!values||this.previous&&values.every((x,j)=>x===this.previous[j]))return;
      this.previous=values;
      return {type:'motion',expanding:false,drag:!release,release:!!release,values,origin:[0.5,0.5,1]};
    }
    const {win,background,origin}=this.active;
    const s=background[SCALE]?.value[0], alpha=background[OPACITY]?.value[0]??this.active.alpha;
    if(!(s>=0.8&&s<=1.05&&alpha>=0&&alpha<=1))return;
    this.active.alpha=alpha;
    // During expansion only the outgoing Home pixels are available.
    // Never paint a guessed incoming app. On collapse the previous swap
    // provides the foreground texture. Clip that texture to live bounds.
    let radius;
    let values=[0.5,0.5,1,s,s,alpha];
    // If the pending background is confirmed by attachment of the
    // very same layer, finish the observed model transition even if
    // the emulated display server is still sending its first samples.
    const o=this.opening;
    if(win.full&&o?.space===win.space&&background.address===o.background){
      values[3]=values[4]=Math.min(o.scale,s);
    }
    const speed=background[SCALE].value[1];
    let velocity=[0,0,0,speed,speed,background[OPACITY]?.value[1]??0];
    if(!win.full){
      const pos=win[POSITION]?.value, rect=win[BOUNDS]?.value;
      const scale=win[SCALE]?.value[0];
      if(!pos||!rect||!near(rect[0],0)||!near(rect[1],0)||!near(rect[2],win.width)||
         !(rect[3]>0&&rect[3]<=win.height+1)||!(scale>=-0.2&&scale<=1.1))return;
      values=[pos[0]/win.width,pos[1]/win.height,rect[3]/win.height,scale,s,1];
      velocity=[pos[2]/win.width,pos[3]/win.height,0,win[SCALE].value[1],speed,0];
      // SpringBoard can animate a mask on a sibling plane. Only use
      // its radius when its entire geometry matches the outgoing
      // window in this transaction and address space.
      let corner=win[RADIUS]?.value;
      if(!corner){
        for(const plane of this.layers.values()){
          if(plane.space!==win.space||plane.full||!plane[RADIUS])continue;
          if(plane[SCALE]?.value[0]!==scale||
             !pos.slice(0,2).every((v,i)=>plane[POSITION]?.value[i]===v)||
             !rect.every((v,i)=>plane[BOUNDS]?.value[i]===v))continue;
          corner=plane[RADIUS].value;
          break;
        }
      }
      if(corner&&corner[0]>=0&&corner[0]<=win.width/2){
        radius=corner[0]/win.width;
        velocity.push(corner[1]/win.width);
      }
      if(values[0]<0||values[0]>1||values[1]<0||values[1]>1)return;
    }
    if(this.previous&&values.every((x,j)=>x===this.previous[j])&&radius===this.active.radius)return;
    this.active.radius=radius;
    this.bridged=false;
    this.previous=values;
    const paired=this.matchesRelease();
    if(paired){
      // The window model is already at its endpoint. Late presentation
      // samples still drive the background, mask radius and swap source.
      values=[...this.closing.values];
      values[4]=s;
      velocity=[0,0,0,0,speed,0,velocity[6]??0];
    }
    // Only the display can verify the projection against both textures.
    // After any proposal a late sample can update a surviving animation
    // but cannot begin another one on pixels from an unrelated swap.
    const continuing=paired&&this.closing.swaps>0;
    return {type:'motion',expanding:win.full,values,origin,velocity,radius,continuing,
            backgroundOrigin:this.active.backgroundOrigin};
  }
}
