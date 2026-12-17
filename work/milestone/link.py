from pathlib import Path
p=Path('app/motion.mjs');s=p.read_text()
s=s.replace('// one address space and one swap interval. Only normalized geometry leaves','// one address space with a bounded lifetime. Only normalized geometry leaves')
s=s.replace('    this.active=null;','    this.active=null;\n    this.changed=-Infinity;\n    this.bridged=false;')
s=s.replace('  swap(frame){\n    this.reset();', '''  swap(frame,now=performance.now()){
    // The raster thread can commit a surface in the middle of a batch
    // of writes on another core. Preserve one recent, incomplete batch
    // across that boundary, never the pixels. Only a new write can draw.
    if(frame.command==='SwapEnd'&&frame.w===this.w&&frame.h===this.h&&
       !this.bridged&&now-this.changed<350){
      const a=this.active;
      if(!a&&this.layers.size){
        this.drag=null;
        this.previous=null;
        this.bridged=true;
        return;
      }
      if(a&&!a.win.full&&this.previous&&this.previous[3]>0.1&&a.win[SCALE]&&
         a.win[POSITION]&&a.win[BOUNDS]&&a.background[SCALE]){
        const [x,y,,scale]=this.previous;
        a.origin=[x,y,scale];
        this.bridged=true;
        return;
      }
    }
    this.reset();''')
s=s.replace('  consume(events){\n    if(!this.w)return;', '''  consume(events,now=performance.now()){
    if(!this.w)return;
    if(now-this.changed>1000&&this.changed!==-Infinity){
      const {w,h}=this;
      this.reset();
      this.w=w;this.h=h;
    }
    this.changed=now;''')
s=s.replace('    this.previous=values;\n    return {type:', '    this.bridged=false;\n    this.previous=values;\n    return {type:')
s=s.replace('          this.drag={space,background:field,scale:modifier};','''          if(this.drag?.space!==space||this.drag.background!==field)
            this.drag={space,background:field,scale:modifier};''')
s=s.replace('    if(!this.active){\n      for(const win', '''    if(this.bridged&&this.active&&!this.active.win[SCALE]){
      this.active=null;
      this.previous=null;
    }
    if(!this.active){
      for(const win''')
s=s.replace('          if(origin[0]<0','          if(!origin.every(Number.isFinite)||origin[0]<0')
p.write_text(s)
