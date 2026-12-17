import {gpuView,filteredMip} from './metal-view.mjs';
import {check} from './metal-wire.mjs';

// Each pass reads just the previous mip and writes the next disjoint
// subresource. A linear view of an sRGB texture would filter in the wrong
// color space, so keep its actual format on both sides.
const shader=`
@group(0) @binding(0) var source:texture_2d<f32>;
@group(0) @binding(1) var linearFilter:sampler;
@vertex fn vs(@builtin(vertex_index) n:u32)->@builtin(position) vec4f {
  let p=array<vec2f,3>(vec2f(-1,-1),vec2f(-1,3),vec2f(3,-1));
  return vec4f(p[n],0,1);
}
@fragment fn fs(@builtin(position) p:vec4f)->@location(0) vec4f {
  let size=max(vec2u(1),textureDimensions(source)/2u);
  return textureSampleLevel(source,linearFilter,p.xy/vec2f(size),0);
}`;

export function generateMips(cmd,encoder,t,budget,scratch,reserve){
  check(t?.kind==='texture'&&t.samples===1&&!t.volume&&
    (t.glass||['rgba8unorm','rgba8unorm-srgb','bgra8unorm','bgra8unorm-srgb','rgba16unorm','rgba16float','r8unorm','r16float','rg8unorm','rg16float'].includes(t.format)),'mipmap texture');
  if(t.mips===1)return;
  const {gpu}=cmd;
  budget((t.mips-1)*t.slices);
  const variants=cmd.mipPipelines??=new Map();
  if(!variants.has(t.format)){
    const module=gpu.createShaderModule({label:'Metal mipmaps',code:shader});
    variants.set(t.format,gpu.createRenderPipeline({layout:'auto',vertex:{module,entryPoint:'vs'},
      fragment:{module,entryPoint:'fs',targets:[{format:t.format}]}}));
  }
  cmd.sampler??=gpu.createSampler({minFilter:'linear',magFilter:'linear'});
  const pipeline=variants.get(t.format);
  for(let layer=0;layer<t.slices;layer++){
    for(let i=1;i<t.mips;i++){
      const previous=filteredMip({cmd,encoder,scratch,reserve},t,i-1,layer);
      const current=gpuView(t,i,1,layer);
      const group=gpu.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
        {binding:0,resource:previous},{binding:1,resource:cmd.sampler}
      ]});
      const pass=encoder.beginRenderPass({colorAttachments:[{view:current,loadOp:'clear',storeOp:'store',clearValue:[0,0,0,0]}]});
      pass.setPipeline(pipeline);pass.setBindGroup(0,group);pass.draw(3);pass.end();
    }
  }
}
