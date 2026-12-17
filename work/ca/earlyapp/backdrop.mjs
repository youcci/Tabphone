// Tags are written by vetro-machine/backdrop.rs after checking the actual
// destination pages and the completed swap. No VM pointers cross this boundary.
import {MODULE,materialColors,samples} from './materials.mjs';
// A rounded material can be drawn once and then updated one tile at a
// time. Keep only the reduced color grid of a continuous confirmed scene.
// A new application, geometry, animation, unrelated surface or power event
// invalidates it. No previous screen texture is used for reconstruction.
export class Backdrop {
  get pending(){return this.pull;}
  set pending(value){
    this.pull?.filtered?.destroy();
    this.pull=value;
  }
  reset(){
    this.pending=null;
    this.clearField();
  }
  clearField(){
    this.field=this.scene=this.plates=null;
    this.count=this.fresh=0;
  }
  // The secondary panel transport only carries a flattened picture.
  // At the start of a Control Center pull, keep one color sample per
  // 8x8 cell, quantized to the guest's 1/8 dim level. Never keep the frame.
  begin({w,h,pixels,stride=w*4,format},now=performance.now()){
    this.pending=null;
    if(w<300||h<300||w>2048||h>4096||stride%4||stride<4*w||
       (format&&format!=='bgra8unorm'&&format!=='rgba8unorm')||
       pixels.byteLength<stride*(h-1)+w*4||pixels.byteLength%4)return;
    const cols=Math.ceil(w/8),rows=Math.ceil(h/8);
    const grid=new Uint32Array(cols*rows),src=new Uint32Array(pixels);
    for(let i=0;i<grid.length;i++){
      const x=Math.min(w-1,i%cols*8+4),y=Math.min(h-1,Math.floor(i/cols)*8+4);
      const c=src[y*(stride/4)+x];
      const r=c>>>16&255,g=c>>>8&255,b=c&255;
      const lo=format==='bgra8unorm'?r:b,hi=format==='bgra8unorm'?b:r;
      grid[i]=0x03000000|((lo+4)>>3)|(((g+4)>>3)<<8)|(((hi+4)>>3)<<16);
    }
    this.pending={grid,w,h,expires:now+30000};
  }
  // Only accept the pull if a dense set of exposed, dimmed pixels
  // still matches the pre-gesture image. Exclude the status bar.
  confirm(w,h,cols,rgbAt,plates){
    const p=this.pending;
    if(!p||w!==p.w||h!==p.h)return;
    let seen=0,same=0,lit=0;
    const changed=new Uint16Array(8*16);
    for(let i=0;i<p.grid.length;i+=3){
      const x=i%cols*8+4,y=Math.floor(i/cols)*8+4;
      if(x>=w||y>=h||y<.09*h)continue;
      // Text and dark glyphs inside a module are not exposed background.
      if(plates.some(r=>x>=r.x-2&&x<r.x+r.w+2&&y>=r.y-2&&y<r.y+r.h+2))continue;
      const rgb=rgbAt(x,y);
      const r=rgb>>>16,g=rgb>>>8&255,b=rgb&255;
      if(Math.max(r,g,b)>36)continue;
      const c=p.grid[i];
      seen++;
      if(Math.abs(r-(c&255))<=1&&Math.abs(g-(c>>>8&255))<=1&&Math.abs(b-(c>>>16&255))<=1){
        same++;
        if((r|g|b)>2)lit++;
      }else changed[Math.floor(y*16/h)*8+Math.floor(x*8/w)]++;
    }
    if(seen<p.grid.length*.10||same<seen*.92||lit<12){
      this.pending=null;
      return;
    }
    // Keep the screen-aligned source for the rest of this opening
    // gesture. The controls can move while the backing scene stays put.
    p.confirmed=true;
    // The full-screen prefilter has no holes. On local changes use
    // the masked field instead of carrying stale content through.
    p.matched=same>=seen*.995&&changed.every(n=>n<6);
    const verified=p.grid.slice();
    for(let i=0;i<p.grid.length;i++){
      const bin=Math.floor(Math.floor(i/cols)*8*16/h)*8+Math.floor(i%cols*8*8/w);
      if(changed[bin]>1)verified[i]=0;
    }
    return verified;
  }
  update(frame,plates,now=performance.now()){
    const incoming=samples(frame);
    const {w,h,pixels,stride=w*4,swap}=frame;
    if(this.pending&&(now>=this.pending.expires||w!==this.pending.w||h!==this.pending.h))this.pending=null;
    const center=plates[0]?.kind===MODULE;
    if(!center&&this.pending?.confirmed)this.pending=null;
    const direct=frame.command==='SwapEnd'&&frame.format==='bgra8unorm'&&frame.surface&&swap;
    const panel=center&&!frame.command&&!frame.format;
    if(!plates.length||(!incoming&&!this.field&&!(center&&this.pending))||(!direct&&!panel)||stride%4){
      this.clearField();
      return;
    }
    const words=new Uint32Array(pixels),pitch=stride/4;
    const cols=Math.ceil(w/8),rows=Math.ceil(h/8);
    const rgbAt=(x,y)=>{
      const c=words[y*pitch+x]&0xffffff;
      return panel?((c&255)<<16)|(c&0xff00)|(c>>>16):c;
    };
    const original=center?this.confirm(w,h,cols,rgbAt,plates):null;
    const stable=this.field&&this.w===w&&this.h===h&&
      (panel||this.swap===undefined||swap>this.swap&&swap-this.swap<=8)&&plates.length===this.plates.length&&
      plates.every(({x,y,w,h,kind,color},i)=>{
        const p=this.plates[i];
        const drift=center?2:0;
        return kind===p.kind&&color===p.color&&Math.abs(w-p.w)<=drift&&Math.abs(h-p.h)<=drift&&
          Math.abs(x-p.x)<=drift&&Math.abs(y-p.y)<=(center?8:0);
      });
    if(!stable&&!incoming&&!original){this.clearField();return;}
    // Validate the visible background, including the gaps between modules.
    // Ignore changes to the status bar and small antialiased edge movements.
    const scene=new Uint32Array(32*52);
    let same=0,compared=0;
    const changed=new Uint8Array(8*16);
    for(let i=0;i<scene.length;i++){
      const x=Math.floor((i%32+.5)*w/32);
      const y=Math.floor((.08+Math.floor(i/32)*.0175)*h);
      const rgb=rgbAt(x,y);
      scene[i]=rgb;
      if(stable){
        const prev=this.scene[i];
        if(center&&((rgb|prev)&0xc0c0c0))continue;
        compared++;
        if(rgb===prev)same++;
        else changed[Math.floor(y*16/h)*8+Math.floor(x*8/w)]=1;
      }
    }
    const keep=stable&&compared>=200&&same>=compared*(center ? .92 : 1);
    const prior=keep?this.field:null;
    if(!prior&&!incoming&&!original){this.clearField();return;}
    const field=new Uint32Array(cols*rows);
    let count=0,fresh=0,disagree=0;
    for(const plate of plates){
      const tag=materialColors.indexOf(plate.color);
      if(tag<=0)continue;
      for(let y=plate.y>>3;y*8<plate.y+plate.h;y++){
        for(let x=plate.x>>3;x*8<plate.x+plate.w;x++){
          const i=y*cols+x;
          const cell=incoming?.[i];
          const live=cell>>>24===tag;
          const bin=Math.floor(y*8*16/h)*8+Math.floor(x*8*8/w);
          const data=live?cell:((!changed[bin]&&prior?.[i])||original?.[i]);
          if(data>>>24!==tag||field[i])continue;
          // Recheck the fill in this cell on every partial refresh, so
          // cached samples cannot follow a moving icon or changed mask.
          const cx=Math.min(w-1,8*x+4),cy=Math.min(h-1,8*y+4);
          if(rgbAt(cx,cy)!==plate.color)continue;
          field[i]=data;
          if(live){
            fresh++;
            if(original&&this.pending.filtered){
              const prev=this.pending.grid[i];
              for(let bit=0;bit<=16;bit+=8){
                if(Math.abs((cell>>>bit&255)-(prev>>>bit&255))>3){disagree++;break;}
              }
            }
          }
          count++;
        }
      }
    }
    if(original&&disagree>fresh*.025)this.pending.matched=false;
    if(!count){this.clearField();return;}
    this.w=w;this.h=h;
    this.swap=swap;
    if(!keep)this.scene=scene;
    this.plates=plates;this.field=field;
    this.count=count;this.fresh=fresh;
    return field;
  }
}
