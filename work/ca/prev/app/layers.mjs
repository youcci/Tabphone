// Presentation between authoritative SwapEnd frames. The source is always
// the current swap. No history of app pixels, guest writes or readbacks.
const layerShader=`
struct Geometry {
  // normalized center XY, clip height as a fraction of the display, scale
  window: vec4f,
  // background scale, opacity, aspect ratio, normalized corner radius
  scene: vec4f,
  // Source window center, scale and background scale. A zero background
  // scale means that the entire source is covered by the window.
  origin: vec4f,
}
struct Vertex {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
}
@vertex fn vertex(@builtin(vertex_index) n: u32) -> Vertex {
  let uv=vec2f(f32((n<<1u)&2u),f32(n&2u));
  return Vertex(vec4f(uv*vec2f(2,-2)+vec2f(-1,1),0,1),uv);
}
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var linearSampler: sampler;
@group(0) @binding(2) var<uniform> g: Geometry;
fn pixel(uv:vec2f)->vec3f {
  return textureSampleLevel(source,linearSampler,uv,0).rgb;
}
// Two columns, one per edge. Each row serves every layer frame until
// the next swap. Include the extra vertical range for scales down to 0.8.
@fragment fn edges(in: Vertex) -> @location(0) vec4f {
  let y=(in.uv.y-0.5)*1.25+0.5;
  var sum=vec3f(0);
  for(var i=0;i<12;i++){
    let row=y+(f32(i)-5.5)*0.024;
    let x=0.01+fract(f32(i)*0.618)*0.047;
    sum+=pixel(vec2f(select(x,1.0-x,in.uv.x>0.5),row));
  }
  return vec4f(sum/12.0,1.0);
}
@group(0) @binding(3) var borders: texture_2d<f32>;
fn background(uv:vec2f)->vec3f {
  // A partial app surface can already expose the real background on
  // this swap. Move that plane with its own Core Animation transform.
  let center=(uv-0.5)/g.scene.x;
  let src=center*g.origin.w+0.5;
  let outside=abs(src-g.origin.xy)-g.origin.z*0.5;
  let distance=max(outside.x,outside.y*g.scene.z);
  let onScreen=all(src>=vec2f(0))&&all(src<=vec2f(1));
  let exposed=select(0.0,smoothstep(0.004,0.026,distance),g.origin.w>0.0&&onScreen);
  if(exposed>=1.0){return pixel(src);}
  // Pixels behind the source window are unavailable. Fill only those
  // areas from the current swap's filtered edges.
  let coord=vec2f(0.25+0.5*smoothstep(-0.5,0.5,center.x),0.5+center.y*0.8);
  let fill=textureSampleLevel(borders,linearSampler,coord,0).rgb*0.612+vec3f(0.027,0.03,0.038);
  if(exposed<=0.0){return fill;}
  return mix(fill,pixel(src),exposed);
}
@fragment fn fragment(in: Vertex) -> @location(0) vec4f {
  let s=g.window.w;
  let p=(in.uv-g.window.xy) / select(s,0.0001,abs(s)<0.0001);
  let clip=vec2f(0.5,g.window.z*0.5);
  let units=vec2f(1,g.scene.z);
  // The actual container mask isn't in the resolved IOSurface. Use
  // the measured radius, limited by the currently interpolated bounds.
  let corner=min(g.scene.w,min(clip.x,clip.y*units.y));
  let edge=(abs(p)-clip)*units+corner;
  let dist=min(max(edge.x,edge.y),0.0)+length(max(edge,vec2f(0)))-corner;
  let aa=max(fwidth(dist),0.0001);
  let cover=1.0-smoothstep(-aa,aa,dist);
  let foreground=pixel(g.origin.xy+p*g.origin.z)*g.scene.y;
  if(cover>=1.0){return vec4f(foreground,1);}
  return vec4f(mix(background(in.uv),foreground,cover),1);
}`;

// Monotone cubic Hermite interpolation. Convert measured derivatives
// from guest seconds to progress along this segment. Clamping both
// tangents prevents a burst of writes from overshooting either sample.
export function interpolate(x,y,v0,v1,dt,t){
  const delta=y-x;
  if(!delta||t===0)return x;
  if(t===1)return y;
  const slope=v=>Math.max(0,Math.min(1.5,v*dt/delta));
  const progress=t*t*(3-2*t)+t*(1-t)*((1-t)*slope(v0)-t*slope(v1));
  return x+delta*progress;
}

// Keep the initial response near a 120 ms time constant. Settle the
// last few percent over the interval before the next guest update.
// A live swap or a new target always takes precedence.
export function approach(t,rate=8){
  if(t<=0||t>=1)return t<=0?0:1;
  return (1-(1+rate*t)*Math.exp(-rate*t))/(1-(1+rate)*Math.exp(-rate));
}
// Check a proposed source rectangle against the last real swap. The
// window and mask may be ahead of the raster thread. Screen-space
// sampling also rejects a final Home surface or an unrelated swap.
// Read the already delivered CPU buffers before recycling. No GPU copy.
export function samePlane(previous,next,origin,proposal){
  if(previous?.command!=='SwapEnd'||next?.command!=='SwapEnd'||
     previous.w!==next.w||previous.h!==next.h||previous.format!==next.format)return false;
  const half=next.format==='rgba16float';
  if(half&&typeof Float16Array==='undefined')return false;
  const view=frame=>{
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
    Math.abs(a[i]-b[j])+Math.abs(a[i+1]-b[j+1])+Math.abs(a[i+2]-b[j+2])<(half ? .21 : 54);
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

export class Layers {
  constructor(display,format){
    this.display=display;
    const {device}=display;
    const module=device.createShaderModule({code:layerShader});
    this.params=device.createBuffer({label:'Layer geometry',size:48,
      usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    const pipeline=(entryPoint,format)=>device.createRenderPipelineAsync({
      layout:'auto',vertex:{module,entryPoint:'vertex'},
      fragment:{module,entryPoint,targets:[{format}]}
    });
    Promise.all([pipeline('edges','rgba16float'),pipeline('fragment',format)])
      .then(([edges,main])=>{this.edges=edges;this.pipeline=main;})
      .catch(()=>{this.pipeline=null;});
    this.frames=0;
  }
  cancel(){
    if(this.raf)cancelAnimationFrame(this.raf);
    this.raf=null;
    this.borders?.destroy();
    this.borders=this.filter=this.edgeSource=null;
    this.current=this.target=this.bind=this.tracks=null;
    this.samples=null;
    this.presentedAt=undefined;
    delete this.display.canvas.dataset.transition;
  }
  rebase(source,frame){
    if(!source||this.expanding||!this.current||!this.edgeSource)return false;
    if(!samePlane(this.display.last,frame,this.origin,source))return false;
    this.origin=source;
    // The texture view is stable, but the filtered edges must be
    // regenerated from the newly uploaded IOSurface before drawing.
    this.filter=this.edgeSource;
    return true;
  }
  move({expanding,values,cancel,origin,velocity,seconds,radius,backgroundOrigin,model,drag,release,continuing}){
    const d=this.display;
    if(cancel){
      if(this.current){this.cancel();d.draw();}
      return;
    }
    if(!this.pipeline||d.last?.command!=='SwapEnd'||!d.ctx||
       document.hidden||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    if(continuing&&(!this.current||this.expanding!==expanding))return;
    if(this.current&&this.expanding!==expanding)this.cancel();
    const estimate=s=>Math.min(0.16,0.5*Math.max(0,1-Math.abs(s)));
    if(!this.current){
      if(values[3]===1&&values[5]===1)return;
      const exposed=!expanding&&origin[2]>0&&origin[2]<1&&backgroundOrigin>=0.8&&backgroundOrigin<=1.05;
      this.expanding=expanding;
      this.origin=[...origin,exposed?backgroundOrigin:0];
      this.current=[origin[0],origin[1],1,origin[2],values[4],1,estimate(origin[2])];
      const source=[{binding:0,resource:d.texture.createView()},{binding:1,resource:d.sampler}];
      this.borders=d.device.createTexture({label:'Layer edges',size:[2,640],format:'rgba16float',
        usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
      this.filter=this.edgeSource=d.device.createBindGroup({layout:this.edges.getBindGroupLayout(0),entries:source});
      this.bind=d.device.createBindGroup({layout:this.pipeline.getBindGroupLayout(0),
        entries:[...source,{binding:2,resource:{buffer:this.params}},{binding:3,resource:this.borders.createView()}]});
      d.canvas.dataset.transition=expanding?'expand':'collapse';
    }
    // Interpolate toward the latest observed values only. Retarget from
    // the visible geometry, coalesce bursts and stop at the last sample.
    const target=[...values,radius??estimate(values[3])];
    // Attaching the presentation modifiers can repeat the exact model
    // pose. Restarting a spring here would undo its current velocity.
    if(this.target&&target.every((x,i)=>x===this.target[i]))return;
    const now=performance.now();
    // Geometry and mask writes often arrive in separate packets a few
    // ms apart. Measure each property's own cadence. A radius update
    // does not change the duration, velocity or guest time of a scale.
    this.samples??=[];
    this.tracks=target.map((to,i)=>{
      if(this.target?.[i]===to)return this.tracks[i];
      const prev=this.samples[i];
      const interval=prev?now-prev.at:260;
      const dt=Number.isFinite(seconds-prev?.seconds)?
        Math.min(0.125,Math.max(0,seconds-prev.seconds)):0;
      const duration=drag||model?1180:release?480:Math.min(520,Math.max(385,interval*1.55));
      const from=this.current[i];
      const v1=velocity?.[i]??0;
      this.samples[i]={at:now,seconds,velocity:v1};
      // A replacement may arrive just before the next refresh. Its
      // source was displayed at the last tick.
      // Carry at most one frame of elapsed time through a retarget.
      const started=this.tracks?.[i]&&this.presentedAt!==undefined?
        Math.max(now-1000/60,this.presentedAt):now;
      return from===to?null:{from,started,duration,spring:!!(model||drag),
        v0:prev?.velocity??0,v1,dt};
    });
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
      return spring?from+(to-from)*approach(t,10):interpolate(from,to,v0,v1,dt,t);
    });
    if(this.display.pendingSurface||next.some((x,i)=>Math.fround(x)!==Math.fround(this.current[i]))){
      this.presentedAt=time;
      this.current=next;
      this.display.draw();
      if(this.current)this.display.canvas.dataset.layerFrames=++this.frames;
    }
    if(this.target&&pending)this.raf=requestAnimationFrame(t=>this.tick(t));
  }
  prepare(encoder){
    if(!this.filter)return;
    const pass=encoder.beginRenderPass({label:'Filter current swap edges',colorAttachments:[{
      view:this.borders.createView(),loadOp:'clear',storeOp:'store',clearValue:[0,0,0,1]
    }]});
    pass.setPipeline(this.edges);
    pass.setBindGroup(0,this.filter);
    pass.draw(3);
    pass.end();
    this.filter=null;
  }
  encode(pass){
    const {device,last}=this.display;
    device.queue.writeBuffer(this.params,0,new Float32Array([...this.current.slice(0,6),last.h/last.w,this.current[6],...this.origin]));
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0,this.bind);
  }
}
