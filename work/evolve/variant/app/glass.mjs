import {glassConstants,makeMetalPipelines} from './metal.mjs';
import {MaterialPass,materialShader} from './material-pass.mjs';
import {MaterialScanner, MODULE, PLATTER} from './materials.mjs';
import {Backdrop} from './backdrop.mjs';

// Prefer verified pre-blend pixels. A normalized separable blur fills
// missing cells from nearby samples and visible pixels on this swap.
export const glassShader=`
struct Plate {
  rect: vec4f,
  key: vec4f,
  curve: vec4f,
}
struct Uniforms {
  // Pixel dimensions, first copied row, signed shape count (negative for Control Center).
  screen: vec4f,
  plates: array<Plate,24>,
}
@group(0) @binding(0) var<uniform> g: Uniforms;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var linearFilter: sampler;
@group(0) @binding(3) var backdrop: texture_2d<f32>;
@group(0) @binding(4) var captured: texture_2d<f32>;

@group(0) @binding(6) var earlyField: texture_2d<f32>;
@group(0) @binding(7) var agreement: texture_2d<f32>;

struct Vertex {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
  @location(1) @interpolate(flat) index: u32,
}
@vertex fn vertex(@builtin(vertex_index) n:u32, @builtin(instance_index) index:u32)->Vertex {
  let uv=vec2f(f32((n<<1u)&2u),f32(n&2u));
  return Vertex(vec4f(uv*vec2f(2,-2)+vec2f(-1,1),0,1),uv,index);
}
fn peak(c:vec3f)->f32 {return max(max(c.x,c.y),c.z);}
fn size()->vec2f {return g.screen.xy-vec2f(0,g.screen.z);}
fn hidden(p:vec2f)->bool {
  for(var i=0u;i<u32(g.screen.w);i++){
    let b=g.plates[i].rect;
    if(all(p>=b.xy-1.0)&&all(p<=b.xy+b.zw+1.0)){return true;}
  }
  return false;
}
@fragment fn across(v:Vertex)->@location(0) vec4f {
  let center=v.uv*size()+vec2f(0,g.screen.z);
  var sum=vec4f(0);
  for(var j=-28;j<=28;j++){
    let p=center+vec2f(f32(j)*g.screen.x/112.0,0);
    var c=textureSampleLevel(src,linearFilter,p/g.screen.xy,0).rgb;
    var valid=false;
    if(g.plates[0].curve.y>0.0 && p.x>=0.0 && p.x<g.screen.x){
      let cell=textureLoad(captured,vec2i(p/8.0),0);
      if(cell.a>0.0){c=cell.rgb;valid=true;}
    }
    if(!valid){
      if(g.screen.w<0){
        // Control Center leaves its underlying surface visible at 1/8.
        if(peak(c)>0.136){continue;}
      }else if(hidden(p)){continue;}
    }
    sum+=vec4f(c,1)*exp(-g.plates[0].curve.z*f32(j*j));
  }
  return sum*0.04;
}
@fragment fn down(v:Vertex)->@location(0) vec4f {
  var sum=vec4f(0);
  let dy=g.screen.x/(112.0*size().y);
  for(var j=-28;j<=28;j++){
    let uv=v.uv+vec2f(0,f32(j)*dy);
    sum+=textureSampleLevel(src,linearFilter,uv,0)*exp(-g.plates[0].curve.z*f32(j*j));
  }
  let fresh=sum.rgb/max(sum.a,0.0001);
  if(g.plates[0].curve.y>1.5){
    let weight=textureSampleLevel(agreement,linearFilter,v.uv,0).r;
    let early=textureSampleLevel(earlyField,linearFilter,v.uv,0).rgb;
    return vec4f(mix(fresh,early,weight),1);
  }
  return vec4f(fresh,1);
}
fn field(p:vec2f)->vec3f {
  let uv=(p-vec2f(0,g.screen.z))/size();
  return textureSampleLevel(backdrop,linearFilter,uv,0).rgb;
}
fn vivid(c:vec3f,s:f32)->vec3f {
  let y=dot(c,vec3f(0.2126,0.7152,0.0722));
  return clamp(mix(vec3f(y),c,s),vec3f(0),vec3f(1));
}
@fragment fn shade(v:Vertex)->@location(0) vec4f {
  let p=v.pos.xy;
  // AIR derivative
  let original=textureLoad(src,vec2i(p),0);
  // A dimmed Control Center backdrop must not show sharp app text between
  // the glass tiles. This pass only draws dimmed background pixels.
  if(v.index==24u){
    if(peak(original.rgb)>0.136){discard;}
    return vec4f(vivid(field(p)*2.65,1.35)+vec3f(.021,.024,.034),1);
  }
  let plate=g.plates[v.index];
  let key=plate.key.rgb;
  let kind=u32(plate.key.w);
  let color=original.rgb;
  let delta=peak(abs(color-key));
  // The guest rounds alpha-blended subcontrol backgrounds a few levels
  // below their plate, especially around the slider glyphs.
  let tolerance=select(0.002,4.5/255.0,kind==4u);
  let child=kind==4u && (peak(abs(color-vec3f(129,129,134)/255.0))<tolerance ||
                        peak(abs(color-vec3f(114,114,117)/255.0))<tolerance);
  // Search text is white antialiased against an almost-white material.
  // Recover the original coverage before replacing the background.
  let ink=kind==2u && key.r>0.8 && all(color>=key-0.002);
  // The full-screen dim pass cannot distinguish a black glyph from
  // a background pixel. Restore those pixels inside confirmed tiles.
  let darkInk=kind==4u && peak(color)<=0.136;
  if(delta>tolerance && !child && !ink && !darkInk){discard;}
  let extent=plate.rect.zw*.5;
  let d=p-plate.rect.xy-extent;
  let r=min(extent.x,extent.y);
  let e=plate.curve.x;
  let q=max((abs(d)-extent+r)/r,vec2f(0));
  let power=pow(q,vec2f(e));
  let depth=r*(1.0-pow(power.x+power.y,1.0/e));
  if(depth < -1.5){discard;}
  if(darkInk){
    if(depth<1.0){discard;}
    return original;
  }
  let grad=pow(q,vec2f(e-1.0))*sign(d);
  let normal=grad/max(0.00001,length(grad));
  let pos=d/extent;
  let unit=max(0.8,g.screen.x/390.0);
  let z=max(0.0,depth/unit);
  let bevel=exp(-z/5.4);
  let rim=exp(-z/0.85);
  let edgeLight=dot(normal,normalize(vec2f(-.62,-.79)));
  let glint=pow(abs(edgeLight),5.0);
  let profile=i32(plate.curve.w);
  var optics=vec4f(min(r*.6/unit,26.0)*bevel,bevel*.42,1.0,0.0);
  if(profile>0){
    optics=textureSampleLevel(response,linearFilter,vec2f(z/32.0,edgeLight*0.5+0.5),profile-1,0);
  }
  let bend=normal*min(r*.6,optics.r*unit);
  let thru=field(p-bend);
  let reflection=field(p+normal*unit*36.0);
  var sheet=vivid(mix(thru,reflection,optics.g),1.25);
  // AIR background
  let light=clamp(.5-.35*pos.x-.45*pos.y,0.0,1.0);
  let pearl=vec3f(.94,.97,1);
  if(kind==4u){
    sheet=vivid(sheet*3.35,1.32)+pearl*(.115+.084*light);
    if(child){sheet=mix(sheet,pearl,.16);}
  }else if(kind==3u){
    sheet=mix(sheet,pearl,.17)+pearl*(.052+.09*light);
  }else if(kind==2u){
    sheet=vivid(sheet,1.9)*.49+pearl*.036;
  }else if(key.r<.5){
    sheet=mix(sheet,pearl,.061)+pearl*(.071*light);
  }else{
    sheet=mix(sheet,pearl,.23+.12*light);
  }
  // Opposite edges catch the grazing light. A narrow, darker band makes
  // the rim readable on both black and white surroundings.
  if(profile>0){
    sheet=sheet*optics.b+pearl*optics.a;
  }else{
    let shadeBand=exp(-abs(z-2.6)*.67);
    sheet=sheet*(1.0-.17*shadeBand-.064*bevel);
    sheet+=pearl*bevel*(.035+.103*glint);
    sheet=mix(sheet,pearl,clamp(rim*(.39+.74*glint)+.025*bevel,0.0,1.0));
  }
  if(ink){
    let alpha=clamp((color.r-key.r)/(1.0-key.r),0.0,1.0);
    sheet=mix(sheet,vec3f(1),min(1.0,alpha*1.25));
  }
  return vec4f(sheet,original.a);
}
${materialShader}`;

const count=24,grid=128,bytes=16+48*count;
export class Glass {
  constructor(device){
    this.device=device;
    this.scanner=new MaterialScanner();
    this.capture=new Backdrop();
    this.values=new Float32Array(bytes/4);
    this.ready=this.compile();
  }
  async compile(){
    const d=this.device;
    try{
      // Pop synchronously so this optional pass cannot swallow errors
      // from the main renderer or the guest's compute queue.
      let built,error;
      d.pushErrorScope('validation');
      try{
        const module=d.createShaderModule({label:'Glass material',code:glassShader});
        const pipeline=(entryPoint,format='rgba16float')=>d.createRenderPipelineAsync({
          label:'Glass '+entryPoint,layout:'auto',vertex:{module,entryPoint:'vertex'},
          fragment:{module,entryPoint,targets:[{format}]}
        });
        built=Promise.all([pipeline('across'),pipeline('down'),pipeline('shade','bgra8unorm'),pipeline('shade','rgba8unorm'),
          pipeline('optics'),pipeline('reduce'),pipeline('prefilter'),pipeline('overlay')]);
      }finally{error=d.popErrorScope();}
      const [[x,y,bgra,rgba,optics,reduce,prefilter,overlay],failure]=await Promise.all([built,error]);
      if(failure)throw Error(failure.message);
      if(this.closed)return false;
      this.pipelines={x,y,bgra8unorm:bgra,rgba8unorm:rgba};
      this.params=d.createBuffer({label:'Glass shapes',size:bytes,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
      this.sampler=d.createSampler({magFilter:'linear',minFilter:'linear'});
      this.material=new MaterialPass(d,{optics,reduce,prefilter,overlay},this.sampler);
      return true;
    }catch(error){
      console.warn('Glass unavailable',error.message);
      return false;
    }
  }
  async installMetal(source){
    const pipelines=await makeMetalPipelines(this.device,glassShader,source);
    if(this.closed)return;
    this.constants=this.device.createBuffer({label:'Glass constants',size:368,
      usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    this.metal=pipelines;
    this.disposeImages();
  }
  disposeImages(){
    this.raw?.destroy();
    this.rows?.destroy();
    this.blur?.destroy();
    this.agreement?.destroy();
    this.samples?.destroy();
    this.raw=this.rows=this.blur=this.samples=this.groups=null;
  }
  close(){
    this.closed=true;
    this.capture.reset();
    this.disposeImages();
    this.material?.close();
    this.params?.destroy();
    this.constants?.destroy();
  }
  resize(w,h,format){
    if(this.raw?.width===w&&this.raw.height===h&&this.raw.format===format)return;
    this.disposeImages();
    const d=this.device;
    if(this.metal)d.queue.writeBuffer(this.constants,0,glassConstants(w,h));
    this.raw=d.createTexture({label:'Current plate source',size:[w,h],format,
      usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING});
    const field=()=>d.createTexture({label:'Glass color field',size:[grid,Math.round(grid*h/w)],
      format:'rgba16float',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
    this.rows=field();this.blur=field();
    this.samples=d.createTexture({label:'Pre-blend backdrop',size:[Math.ceil(w/8),Math.ceil(h/8)],
      format:'rgba8unorm',usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING});
    const group=(pipeline,src,extra=[])=>d.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
      {binding:0,resource:{buffer:this.params}},{binding:1,resource:src.createView()},
      {binding:2,resource:this.sampler},...extra]});
    this.agreement=d.createTexture({label:'Unchanged regions',size:[8,16],format:'r8unorm',
      usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING});
    this.groups=[group(this.pipelines.x,this.raw,[{binding:4,resource:this.samples.createView()}]),
      this.downGroup(this.samples),this.shadeGroup(this.blur)];
  }
  downGroup(field){
    return this.device.createBindGroup({layout:this.pipelines.y.getBindGroupLayout(0),entries:[
      {binding:0,resource:{buffer:this.params}},{binding:1,resource:this.rows.createView()},
      {binding:2,resource:this.sampler},{binding:6,resource:field.createView()},
      {binding:7,resource:this.agreement.createView()}]});
  }
  shadeGroup(field){
    return this.device.createBindGroup({layout:this.metal?.group||this.pipelines[this.raw.format].getBindGroupLayout(0),entries:[
      {binding:0,resource:{buffer:this.params}},{binding:1,resource:this.raw.createView()},
      {binding:2,resource:this.sampler},{binding:3,resource:field.createView()},
      {binding:5,resource:this.material.profiles.createView()},
      ...(this.metal?[{binding:8,resource:{buffer:this.constants}}]:[])]});
  }
  encode(encoder,texture,frame){
    this.early=this.mixed=false;this.shaped=0;this.variants=0;
    if(!this.pipelines||!this.pipelines[texture.format]){this.capture.reset();return 0;}
    let plates=this.scanner.scan(frame,this.capture.plates);
    const samples=this.capture.update(frame,plates);
    if(!samples)plates=plates.filter(p=>p.kind!==PLATTER);
    if(!plates.length){
      if(this.capture.pending?.view)this.capture.pending=null;
      return 0;
    }
    const center=plates[0].kind===MODULE;
    const {w,h}=frame;
    this.resize(w,h,texture.format);
    const pending=this.capture.pending;
    const full=center?!!(samples&&pending?.matched&&pending.filtered):
      this.capture.matchesView(frame,plates,samples);
    if(pending?.view&&!full)this.capture.pending=null;
    this.mixed=!!(center&&samples&&pending?.mask&&pending.filtered);
    this.early=full||this.mixed;
    if(this.mixed)this.device.queue.writeTexture({texture:this.agreement},pending.mask,{bytesPerRow:8},[8,16]);
    if(samples&&!full)this.device.queue.writeTexture({texture:this.samples},samples,
      {bytesPerRow:this.samples.width*4},[this.samples.width,this.samples.height]);
    const top=center||this.early?0:Math.max(0,Math.min(Math.floor(h*.55),...plates.map(p=>p.y-Math.ceil(w*.26))));
    this.values.set([w,h,top,center?-plates.length:plates.length]);
    plates.forEach(({x,y,w,h,kind,color,exponent},i)=>{
      const profile=this.material.profile(kind);
      if(profile)this.shaped++;
      this.values[15+12*i]=profile;
      this.values.set([x,y,w,h,(color>>16)/255,(color>>8&255)/255,(color&255)/255,kind,exponent],4+12*i);
    });
    this.values[13]=this.mixed?2:samples?1:0;
    // Narrow the blur only when the draw supplies enough hidden color.
    const area=plates.reduce((sum,p)=>sum+p.w*p.h,0);
    this.values[14]=.005+.012*Math.min(1,this.capture.count*160/area);
    this.device.queue.writeBuffer(this.params,0,this.values,0,4+12*plates.length);
    // Write only to the display texture. Retain the pristine host buffer
    // for the next plane check, the on/off switch and device loss.
    const origin=[0,top];
    encoder.copyTextureToTexture({texture,origin},{texture:this.raw,origin},[w,h-top]);
    const render=(target,loadOp)=>encoder.beginRenderPass({label:'Glass',colorAttachments:[{
      view:target.createView(),loadOp,storeOp:'store',clearValue:[0,0,0,0]
    }]});
    if(!full){
      const filter=(pipeline,target,bind)=>{
        const pass=render(target,'clear');
        pass.setPipeline(pipeline);pass.setBindGroup(0,bind);pass.draw(3);pass.end();
      };
      filter(this.pipelines.x,this.rows,this.groups[0]);
      filter(this.pipelines.y,this.blur,this.mixed?this.downGroup(pending.filtered):this.groups[1]);
    }
    const pass=render(texture,'load');
    let current=null;
    const select=kind=>{
      // The software path has no command encoder. Choose the closest
      // available function for each recognized class of material.
      const wanted=[0,0,1,3,2,0][kind];
      let next=this.pipelines[texture.format];
      if(this.metal){
        const {functions,first}=this.metal;
        const id=functions[wanted]?wanted:first;
        next=functions[id][texture.format];
        if(kind)this.variants|=1<<id;
      }
      if(next!==current){pass.setPipeline(next);current=next;}
    };
    select(0);
    pass.setBindGroup(0,full?this.shadeGroup(pending.filtered):this.groups[2]);
    if(center)pass.draw(3,1,0,count);
    for(let i=0;i<plates.length;i++){
      const b=plates[i];
      select(b.kind);
      pass.setScissorRect(b.x,b.y,b.w,b.h);
      pass.draw(3,1,0,i);
    }
    pass.end();
    return plates.length;
  }
}
