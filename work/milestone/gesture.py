from pathlib import Path
p=Path('app/motion.mjs');s=p.read_text()
s=s.replace('    this.active=null;','    this.active=null;\n    this.drag=null;')
s=s.replace('      const id=space', '''      if(kind===4){
        // A live drag can precede the modifier transaction. Look for
        // the centered background plus two synchronized window planes.
        // Each candidate lasts at most one display swap.
        if(this.active)continue;
        const factor=Math.round(this.w/w);
        if(factor<1||factor>4||!near(factor*w,this.w)||!near(factor*h,this.h)||!near(2*x,w))continue;
        if(near(modifier,0.88)&&near(2*y,h)){
          this.drag={space,background:field,scale:modifier};
        }else if(this.drag?.space===space&&this.drag.background!==field&&
          modifier>0.15&&modifier<1&&y>0&&2*y<h){
          const d=this.drag,prev=d.window;
          if(prev&&prev.field!==field&&Math.abs(prev.scale-modifier)<1e-6&&near(prev.y,y)){
            d.values=[x/w,y/h,1,modifier,d.scale,1];
          }
          d.window={field,scale:modifier,y};
        }
        continue;
      }
      const id=space''')
s=s.replace('    if(!this.active)return;', '''    if(!this.active){
      const values=this.drag?.values;
      if(!values||this.previous&&values.every((x,j)=>x===this.previous[j]))return;
      this.previous=values;
      return {type:'motion',expanding:false,values,origin:[0.5,0.5,1]};
    }''')
p.write_text(s)
