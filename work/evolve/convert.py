from pathlib import Path
p=Path("app/metal-compute.mjs")
s=p.read_text().replace('export class Compute{','''// Single- and two-channel normalized targets and BGRA are common in MPS.
// WebGPU storage bindings only support some attachment formats. Convert in
// GPU order on both sides of the dispatch to preserve untouched pixels,
// including kernels with an offset destination or a partial last group.
const intermediates=new Map([
  ['r8unorm','rgba8unorm'],['rg8unorm','rgba8unorm'],['bgra8unorm','rgba8unorm'],
  ['r16float','rgba16float'],['rg16float','rgba16float']
]);
const channelShader=\u0060
@group(0) @binding(0) var source:texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) n:u32)->@builtin(position) vec4f {
  let p = array<vec2f,3>(vec2f(-1,-1),vec2f(-1,3),vec2f(3,-1));
  return vec4f(p[n],0,1);
}
@fragment fn fs(@builtin(position) p:vec4f)->@location(0) vec4f {
  return textureLoad(source,vec2i(p.xy),0);
}\u0060;
function convert(cmd,encoder,src,dst){
  const {gpu}=cmd;
  const pipelines=cmd.conversions??=new Map();
  if(!pipelines.has(dst.format)){
    const module=gpu.createShaderModule({label:'Metal texture channels',code:channelShader});
    pipelines.set(dst.format,gpu.createRenderPipeline({layout:'auto',vertex:{module,entryPoint:'vs'},
      fragment:{module,entryPoint:'fs',targets:[{format:dst.format}]}}));
  }
  const pipe=pipelines.get(dst.format);
  const group=gpu.createBindGroup({layout:pipe.getBindGroupLayout(0),
    entries:[{binding:0,resource:src.handle.createView()}]});
  const pass=encoder.beginRenderPass({colorAttachments:[{view:dst.handle.createView(),
    loadOp:'clear',storeOp:'store',clearValue:[0,0,0,0]}]});
  pass.setPipeline(pipe);pass.setBindGroup(0,group);pass.draw(3);pass.end();
}

export class Compute{''').replace("storageFormats.has(dst.format)&&dst.mips===1","(storageFormats.has(dst.format)||intermediates.has(dst.format))&&dst.mips===1").replace("src.glass||['r8unorm','r16float'].includes(src.format)","src.glass||intermediates.has(src.format)").replace('    const pipeline=specialize(gpu,this.kernel,dst.format);','''    let output=dst;
    const format=intermediates.get(dst.format);
    if(format){
      const size=[dst.width,dst.height];
      this.reserve(dst.width*dst.height*(format==='rgba8unorm'?4:8));
      const usage=GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.RENDER_ATTACHMENT;
      output={format,handle:gpu.createTexture({size,format,usage})};
      this.scratch.push(output.handle);
      convert(this.cmd,this.encoder,dst,output);
    }
    const pipeline=specialize(gpu,this.kernel,output.format);''').replace('binding:3,resource:dst.handle.createView()', 'binding:3,resource:output.handle.createView()').replace('    this.sync(dst,true);','    if(output!==dst)convert(this.cmd,this.encoder,output,dst);\n    this.sync(dst,true);')
p.write_text(s)
