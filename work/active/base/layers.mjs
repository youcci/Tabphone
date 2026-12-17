// Presentation between authoritative SwapEnd frames. The source is always
// the current swap. No history of app pixels, guest writes or readbacks.
const layerShader=`
struct Geometry {
  // normalized center XY, clip height as a fraction of the display, scale
  window: vec4f,
  // background scale, opacity, aspect ratio, normalized corner radius
  scene: vec4f,
  // The outgoing window can already occupy only part of the last swap.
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
  // Diffuse the edges of the current swap into the uncovered area.
  // Never reuse a previous app's pixels or paint a guessed destination.
  let center=(in.uv-0.5)/g.scene.x+0.5;
  var left=vec3f(0);
  var right=vec3f(0);
  for(var i=0;i<12;i++){
    let row=center.y+(f32(i)-5.5)*0.024;
    let x=0.01+fract(f32(i)*0.618)*0.047;
    left+=pixel(vec2f(x,row));
    right+=pixel(vec2f(1.0-x,row));
  }
  let backdrop=mix(left,right,smoothstep(0.0,1.0,center.x))*0.051+vec3f(0.027,0.03,0.038);
  return vec4f(mix(backdrop,foreground,cover),1);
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

export class Layers {
  constructor(display,format){
    this.display=display;
    const {device}=display;
    const module=device.createShaderModule({code:layerShader});
    this.params=device.createBuffer({label:'Layer geometry',size:48,
      usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    device.createRenderPipelineAsync({
      layout:'auto',vertex:{module,entryPoint:'vertex'},
      fragment:{module,entryPoint:'fragment',targets:[{format}]}
    }).then(p=>{this.pipeline=p;}).catch(()=>{this.pipeline=null;});
    this.frames=0;
  }
  cancel(){
    if(this.raf)cancelAnimationFrame(this.raf);
    this.raf=null;
    this.current=this.target=this.bind=this.velocity=null;
    this.seconds=undefined;
    delete this.display.canvas.dataset.transition;
  }
  move({expanding,values,cancel,origin,velocity,seconds,radius}){
    const d=this.display;
    if(cancel){
      if(this.current){this.cancel();d.draw();}
      return;
    }
    if(!this.pipeline||d.last?.command!=='SwapEnd'||!d.ctx||
       document.hidden||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
    const estimate=s=>Math.min(0.16,0.5*Math.max(0,1-Math.abs(s)));
    if(!this.current){
      if(values[3]===1&&values[5]===1)return;
      this.origin=origin;
      this.current=[origin[0],origin[1],1,origin[2],values[4],1,estimate(origin[2])];
      this.bind=d.device.createBindGroup({layout:this.pipeline.getBindGroupLayout(0),
        entries:[{binding:0,resource:d.texture.createView()},{binding:1,resource:d.sampler},
                 {binding:2,resource:{buffer:this.params}}]});
      d.canvas.dataset.transition=expanding?'expand':'collapse';
    }
    // Interpolate toward the latest observed values only. Retarget from
    // the visible geometry, coalesce bursts and stop at the last sample.
    const now=performance.now();
    const interval=this.target?now-this.started:260;
    this.duration=Math.min(360,Math.max(120,interval));
    this.started=now;
    this.start=this.current;
    this.dt=Number.isFinite(seconds-this.seconds)?Math.min(0.125,Math.max(0,seconds-this.seconds)):0;
    this.seconds=seconds;
    this.v0=this.velocity;
    this.velocity=velocity;
    this.target=[...values,radius??estimate(values[3])];
    if(!this.raf)this.raf=requestAnimationFrame(t=>this.tick(t));
  }
  tick(time){
    this.raf=null;
    if(!this.target)return;
    const t=Math.max(0,Math.min(1,(time-this.started)/this.duration));
    const next=this.start.map((x,i)=>interpolate(x,this.target[i],
      this.v0?.[i]??0,this.velocity?.[i]??0,this.dt,t));
    if(next.some((x,i)=>Math.fround(x)!==Math.fround(this.current[i]))){
      this.current=next;
      this.display.draw();
      if(this.current)this.display.canvas.dataset.layerFrames=++this.frames;
    }
    if(this.target&&t<1)this.raf=requestAnimationFrame(t=>this.tick(t));
  }
  encode(pass){
    const {device,last}=this.display;
    device.queue.writeBuffer(this.params,0,new Float32Array([...this.current.slice(0,6),last.h/last.w,this.current[6],...this.origin,0]));
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0,this.bind);
  }
}
