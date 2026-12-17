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
  // One sample per 8x8 cell. Control Center uses the 1/8 dim level.
  // Ordinary glass needs undimmed BGRA samples for the separate check
  // against the next source-over draw. Never keep the full frame.
  begin({w,h,pixels,stride=w*4,format,swap},now=performance.now(),view=false){
    this.pending=null;
    if(w<300||h<300||w>2048||h>4096||stride%4||stride<4*w||
       (format&&format!=='bgra8unorm'&&format!=='rgba8unorm')||
       pixels.byteLength<stride*(h-1)+w*4||pixels.byteLength%4)return;
    const cols=Math.ceil(w/8),rows=Math.ceil(h/8);
    const grid=new Uint32Array(cols*rows),src=new Uint32Array(pixels);
    for(let i=0;i<grid.length;i++){
      const x=Math.min(w-1,i%cols*8+4),y=Math.min(h-1,Math.floor(i/cols)*8+4);
      const c=src[y*(stride/4)+x];
      if(view){grid[i]=c&0xffffff;continue;}
      const r=c>>>16&255,g=c>>>8&255,b=c&255;
      const lo=format==='bgra8unorm'?r:b,hi=format==='bgra8unorm'?b:r;
      grid[i]=0x03000000|((lo+4)>>3)|(((g+4)>>3)<<8)|(((hi+4)>>3)<<16);
    }
    this.pending={grid,w,h,view,swap,expires:now+(view?6000:30000)};
  }
  // An app can set up glass before it has presented any of its content.
  // Never assume a previous app is the backdrop. Require unchanged exposed
  // pixels AND independent source-over samples beneath every shape.
  matchesView(frame,plates,field,now=performance.now()){
    const p=this.pending;
    if(!p?.view||!p.filtered)return false;
    const {w,h,swap,pixels,stride=w*4}=frame;
    if(!field||!this.fresh||!frame.backdrop||frame.command!=='SwapEnd'||frame.format!=='bgra8unorm'||
       !p.swap||!swap||swap<=p.swap||swap-p.swap>4||now>=p.expires||p.w!==w||p.h!==h)return false;
    const words=new Uint32Array(pixels),cols=Math.ceil(w/8),live=samples(frame);
    if(!live||field.length!==p.grid.length||!plates.length)return false;
    const counts=new Uint32Array(plates.length);
    let exposed=0;
    for(let i=0;i<field.length;i++){
      const x=Math.min(w-1,i%cols*8+4),y=Math.min(h-1,Math.floor(i/cols)*8+4);
      const old=p.grid[i];
      if(live[i]&&field[i]===live[i]){
        const cell=live[i];
        if(Math.abs((cell&255)-(old>>>16))>4||
           Math.abs((cell>>>8&255)-(old>>>8&255))>4||
           Math.abs((cell>>>16&255)-(old&255))>4)return false;
        for(let j=0;j<plates.length;j++){
          const r=plates[j];
          if(x>=r.x&&x<r.x+r.w&&y>=r.y&&y<r.y+r.h&&
             materialColors[cell>>>24]===r.color)counts[j]++;
        }
      }else if(!plates.some(r=>x>=r.x-1&&x<r.x+r.w+1&&y>=r.y-1&&y<r.y+r.h+1)){
        if((words[y*(stride/4)+x]&0xffffff)!==old)return false;
        exposed++;
      }
    }
    return exposed>field.length*.5&&plates.every((r,i)=>counts[i]>=Math.max(12,r.w*r.h*.45/64));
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
    // A widget can update after we submit. Once a region diverges,
    // use the newer draw for that region for the rest of the pull.
    p.invalid??=new Uint8Array(8*16);
    for(let i=0;i<changed.length;i++)if(changed[i]>1)p.invalid[i]=1;
    const verified=p.grid.slice();
    for(let i=0;i<p.grid.length;i++){
      const bin=Math.floor(Math.floor(i/cols)*8*16/h)*8+Math.floor(i%cols*8*8/w);
      if(p.invalid[bin])verified[i]=0;
    }
    return verified;
  }
  update(frame,plates,now=performance.now()){
    const incoming=samples(frame);
    const {w,h,pixels,stride=w*4,swap}=frame;
    if(this.pending&&(now>=this.pending.expires||w!==this.pending.w||h!==this.pending.h))this.pending=null;
    const center=plates[0]?.kind===MODULE;
    if((center&&this.pending?.view)||(!center&&this.pending?.confirmed))this.pending=null;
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
    const misses=original&&this.pending.filtered?new Uint16Array(8*16):null;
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
            if(misses){
              const prev=this.pending.grid[i];
              for(let bit=0;bit<=16;bit+=8){
                if(Math.abs((cell>>>bit&255)-(prev>>>bit&255))>3){misses[bin]++;disagree++;break;}
              }
            }
          }
          count++;
        }
      }
    }
    if(misses){
      const p=this.pending;
      if(fresh>64&&disagree>=fresh*.9)p.invalid.fill(1);
      for(let i=0;i<misses.length;i++)if(misses[i]>1)p.invalid[i]=1;
      p.matched=!p.invalid.some(Boolean);
      p.mask=p.matched?null:validRegions(p.invalid);
    }
    if(!count){this.clearField();return;}
    this.w=w;this.h=h;
    this.swap=swap;
    if(!keep)this.scene=scene;
    this.plates=plates;this.field=field;
    this.count=count;this.fresh=fresh;
    return field;
  }
}

// Leave a full bin of clearance around every dirty bin. The reduced
// texture is sampled bilinearly by the vertical blur. Keep its transition
// outside the affected area, including the edge of the Gaussian kernel.
function validRegions(invalid){
  const valid=new Uint8Array(8*16).fill(255);
  for(let i=0;i<invalid.length;i++){
    if(!invalid[i])continue;
    const x=i%8,y=i>>3;
    for(let j=Math.max(0,y-1);j<=Math.min(15,y+1);j++)
      valid.fill(0,j*8+Math.max(0,x-1),j*8+Math.min(8,x+2));
  }
  return valid.some(Boolean)?valid:null;
}
