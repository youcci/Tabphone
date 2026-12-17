// Inputs are the software branch decisions in vetro-machine/material.rs.
// These coefficients implement our own optical model. Carryseed skips
// constructing the original filter chain on this renderer.
import {MODULE,SELECTION,PLATTER} from './materials.mjs';
export const BACKDROP=1,GLASS=2,LENS=3,TILE=4,OVERLAY=5;

// Two coordinates independent of the final rounded rectangle: distance to
// its boundary in points and the normal's projection onto the light. The
// texture contains displacement, reflected fraction, gain and additive light.
export const materialShader=`
@group(0) @binding(5) var response: texture_2d_array<f32>;
@fragment fn optics(v:Vertex)->@location(0) vec4f {
  let z=v.uv.x*32.0;
  let incidence=v.uv.y*2.0-1.0;
  let highlight=pow(abs(incidence),6.0);
  // CoreMaterial backdrop, UIViewGlass, tab selection, module platter.
  let widths=array<f32,4>(5.4,6.2,4.0,7.2);
  let thickness=array<f32,4>(16,22,12,25);
  let strength=array<f32,4>(0.62,0.87,0.78,1.0);
  let k=v.index;
  let slope=exp(-z/widths[k]);
  let angle=slope*1.24;
  let refracted=asin(sin(angle)/1.46);
  let shift=thickness[k]*tan(angle-refracted);
  let fresnel=0.035+0.965*pow(1.0-cos(angle),5.0);
  let reflection=slope*(0.26+fresnel);
  let rim=exp(-z/0.82);
  let specular=strength[k]*min(1.0,rim*(0.54+highlight*0.91)+0.03*slope);
  let gain=(1.0-specular)*(1.0-0.18*exp(-abs(z-2.6)*0.67)-0.055*slope);
  let shine=specular+slope*(0.033+0.13*highlight)*(1.0-specular);
  return vec4f(shift,reflection,gain,shine);
}

// The overlay's software path applies a black 7/8 tint. Filter the actual
// visible underlay before that happens, keeping extra precision for highlights.
// All taps use screen coordinates, so moving controls do not drag the backdrop.
fn gaussian(uv:vec2f,dir:vec2f)->vec3f {
  var sum=vec3f(0);
  var norm=0.0;
  for(var i=-18;i<=18;i++){
    let weight=exp(-0.016*f32(i*i));
    sum+=weight*textureSampleLevel(src,linearFilter,uv+dir*f32(i),0).rgb;
    norm+=weight;
  }
  return sum/norm;
}
@fragment fn prefilter(v:Vertex)->@location(0) vec4f {
  let c=gaussian(v.uv,vec2f(1.0/144.0,0.0));
  return vec4f(c,1);
}
@fragment fn overlay(v:Vertex)->@location(0) vec4f {
  let dims=vec2f(textureDimensions(src));
  let c=gaussian(v.uv,vec2f(0.0,dims.x/(144.0*dims.y)));
  return vec4f(vivid(c,1.10)*0.125,1);
}`;

export class MaterialPass {
  constructor(device,pipelines,sampler){
    this.device=device;
    this.pipelines=pipelines;
    this.sampler=sampler;
    this.profiles=device.createTexture({label:'Glass optical profiles',size:[192,64,4],
      format:'rgba16float',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.RENDER_ATTACHMENT});
    this.reset();
  }
  reset(){
    this.kinds=this.prepared=this.requests=0;
  }
  close(){this.profiles.destroy();}
  profile(shape){
    const mask=this.kinds;
    const id=shape===MODULE?TILE:shape===SELECTION?LENS:
      shape===PLATTER&&(mask&1)?BACKDROP:GLASS;
    if(mask&(1<<(id-1)))return id;
    return id===GLASS&&(mask&1)?BACKDROP:0;
  }
  submit(kind,pending,source){
    if(!Number.isInteger(kind)||kind<1||kind>OVERLAY)return;
    const d=this.device,bit=1<<(kind-1);
    this.requests++;
    if(kind===OVERLAY){
      if(!pending||pending.filtered||pending.confirmed||!source||
         pending.w!==source.width||pending.h!==source.height||performance.now()>=pending.expires)return;
      this.preblur(pending,source);
      this.prepared++;
    }else if(!(this.kinds&bit)){
      const encoder=d.createCommandEncoder();
      const view=this.profiles.createView({dimension:'2d',baseArrayLayer:kind-1,arrayLayerCount:1});
      const pass=encoder.beginRenderPass({label:'Prepare glass profile',colorAttachments:[
        {view,loadOp:'clear',storeOp:'store',clearValue:[0,0,0,0]}]});
      pass.setPipeline(this.pipelines.optics);
      pass.draw(3,1,0,kind-1);
      pass.end();
      d.queue.submit([encoder.finish()]);
    }
    this.kinds|=bit;
  }
  preblur(pending,source){
    const d=this.device;
    const size=[192,Math.max(1,Math.round(192*pending.h/pending.w))];
    const image=label=>d.createTexture({size,label,format:'rgba16float',
      usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.RENDER_ATTACHMENT});
    const rows=image('Overlay horizontal blur');
    let filtered;
    try{
      filtered=image('Pre-composition overlay');
      const encoder=d.createCommandEncoder();
      const filter=(pipeline,input,output)=>{
        const bind=d.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
          {binding:1,resource:input.createView()},{binding:2,resource:this.sampler}]});
        const pass=encoder.beginRenderPass({label:'Filter overlay before fill',colorAttachments:[
          {view:output.createView(),loadOp:'clear',storeOp:'store',clearValue:[0,0,0,0]}]});
        pass.setPipeline(pipeline);pass.setBindGroup(0,bind);pass.draw(3);pass.end();
      };
      filter(this.pipelines.prefilter,source,rows);
      filter(this.pipelines.overlay,rows,filtered);
      d.queue.submit([encoder.finish()]);
      pending.filtered=filtered;
    }finally{
      rows.destroy();
      if(!pending.filtered)filtered?.destroy();
    }
  }
}
