from pathlib import Path
src=Path('stretch/prebridge')
def edit(n,sub):
 s=(src/n).read_text()
 for a,b in sub:
  assert a in s,a
  s=s.replace(a,b,1)
 Path('app',n).write_text(s)
edit('motion.mjs',[
('across that boundary, never the pixels. Only a new write can draw.', '''across that boundary. For a confirmed release, the display can
    // verify the last drag pose against the incoming texture.'''),
('''      if(!a&&this.layers.size){
        this.icon=this.opening=null;
        this.drag=null;''','''      const d=this.drag,c=this.closing;
      if(c&&d?.values&&now-c.at<1400&&c.swaps<2&&
         (!a||this.matchesRelease())&&(!c.initial||c.initial===d.values[3])){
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
        this.drag=this.closing=null;'''),
('''        // A registered app plane is now baked into this partial surface.
        // Its actual pose, not the endpoint or interpolated pose, is the
        // new source rectangle. Only bridge the first release swap.
        if(this.closing&&!this.closing.rebased&&this.matchesRelease()&&
           Math.abs(scale-this.drag.values[3])<1e-5&&scale<1){
          this.closing.rebased=true;
          return [...a.origin,a.backgroundOrigin];
        }
''',''),
('this.closing={values:', 'this.closing={at:now,swaps:0,values:'),
('''          if(this.drag?.space!==space||this.drag.background!==field)
            this.drag={space,background:field,scale:modifier,factor};''','''          if(this.drag?.space!==space||this.drag.background!==field){
            this.closing=null;
            this.drag={space,background:field,scale:modifier,factor};
          }'''),
('''            d.values=[x/w,y/h,1,modifier,d.scale,1];
            if(!d.planes||!near(d.scaleAtDrag,modifier))d.planes=new Set();''','''            if(!d.planes||Math.abs(d.values[3]-modifier)>1e-6||!near(d.window.y,y)){
              this.closing=null;
              d.planes=new Set();
            }
            d.values=[x/w,y/h,1,modifier,d.scale,1];'''),
('            d.scaleAtDrag=modifier;\n',''),
('this.active={win,background,origin,alpha:1,backgroundOrigin:win.full?0:background[SCALE].value[0]};','''this.active={win,background,origin,alpha:1,backgroundOrigin:win.full?0:background[SCALE].value[0]};
          if(this.matchesRelease()){
            this.closing.initial=scale;
            if(Math.abs(scale-this.drag.values[3])>1e-5)this.closing=null;
            else this.closing.initial=this.drag.values[3];
          }'''),
('&&(!c.initial||c.initial===d.values[3])',''),
('            this.closing.initial=scale;\n',''),
('            else this.closing.initial=this.drag.values[3];\n',''),
('||!near(d.window.y,y)', '||!near(d.values[1]*h,y)')
])
s="""// Check a proposed source rectangle against the last real swap. The
// window and mask may be ahead of the raster thread. Screen-space
// sampling also rejects a final Home surface or an unrelated swap.
// Read the already delivered CPU buffers before recycling. No GPU copy.
export function samePlane(previous,next,origin,proposal){
  if(previous?.command!=='SwapEnd'||next?.command!=='SwapEnd'||
     previous.w!==next.w||previous.h!==next.h||previous.format!==next.format)return false;
  const half=next.format==='rgba16float';
  if(half&&typeof Float16Array==='undefined')return false;
  const view=frame=>{
    const pixels=half?new Float16Array(frame.pixels):new Uint8Array(frame.pixels);
    const pitch=(frame.stride||frame.w*(half?8:4))/(half?2:1);
    return (x,y)=>{
      if(!(x>=0&&y>=0&&x<1&&y<1))return -1;
      return Math.floor(y*frame.h)*pitch+4*Math.floor(x*frame.w);
    };
  };
  const old=view(previous),fresh=view(next);
  const bytes=half?Float16Array:Uint8Array;
  const a=new bytes(previous.pixels),b=new bytes(next.pixels);
  const similar=(i,j)=>i>=0&&j>=0&&
    Math.abs(a[i]-b[j])+Math.abs(a[i+1]-b[j+1])+Math.abs(a[i+2]-b[j+2])<(half?.21:54);
  let match=0,total=0,different=0;
  for(let y=-10;y<=10;y++)for(let x=-5;x<=5;x++){
    const u=x*.074,v=y*.04;
    const i=old(origin[0]+u*origin[2],origin[1]+v*origin[2]);
    const j=fresh(proposal[0]+u*proposal[2],proposal[1]+v*proposal[2]);
    if(i<0||j<0)continue;
    total++;
    if(similar(i,j))match++;
    if(!similar(i,fresh(origin[0]+u*origin[2],origin[1]+v*origin[2])))different++;
  }
  return total>=160&&match>=total*.88&&(origin[3]>0||different>total*.1);
}

""".replace('    const pixels=half?new Float16Array(frame.pixels):new Uint8Array(frame.pixels);\n','')
edit('layers.mjs',[
('export class Layers {',s+'export class Layers {'),
('  rebase(source){','  rebase(source,frame){'),
('    this.origin=source;', '''    if(!samePlane(this.display.last,frame,this.origin,source))return false;
    this.origin=source;''')
])
edit('display.mjs',[('rebase(frame.rebase)','rebase(frame.rebase,frame)')])
edit('ui.js',[("      $('format').textContent='WebGPU · SwapEnd · '+d.w", """      const stage=c.dataset.transition?'Layers':'SwapEnd';
      $('format').textContent='WebGPU · '+stage+' · '+d.w""")])
