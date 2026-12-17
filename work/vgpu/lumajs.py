from pathlib import Path
src=Path('vgpu/fixed-two/metal-pipeline.mjs').read_text()
s=src.replace('const colorPrelude=textured=>`','''// Metal's [[color(0)]] input must observe earlier fragments in this
// attachment. A pass split in Render.end supplies its read-only view.
const lumaPrelude=`
struct AirVertex {
  @builtin(position) position:vec4f,
  @location(0) color:vec4f,
  @location(1) uv:vec2f
}
@group(0) @binding(0) var<uniform> metalData:array<vec4u,29>;
@group(0) @binding(1) var lumaTable:texture_2d<f32>;
@group(0) @binding(2) var linearFilter:sampler;
@group(0) @binding(3) var prior:texture_2d<f32>;
@vertex fn vs(@location(0) p:vec4f,@location(1) uv:vec2f,@location(3) c:vec4f)->AirVertex {
  return airVertex(p,uv,quantizeToF16(c));
}
@fragment fn fs(v:AirVertex)->@location(0) vec4f {
  let background=textureLoad(prior,vec2i(v.position.xy),0);
  return airLuma(v.position,v.color,v.uv,quantizeToF16(background));
}
`;
const colorPrelude=textured=>`''')
s=s.replace("    if(!fixed&&(vs!==vertex||profile<0)){", """    const luma=vs==='std_vert1_lph'&&fs==='luma_boost_lph';
    if(!luma&&!fixed&&(vs!==vertex||profile<0)){""")
s=s.replace('    const count=fixed?4:3;', '    const count=fixed||luma?4:3;')
s=s.replace(')),fixed?9:4,params(64));',')),luma?11:fixed?9:4,params(64));').replace(')),fixed?10:profile+5,params(72));',')),luma?12:fixed?10:profile+5,params(72));')
s=s.replace('code:(fixed?colorPrelude(textured):prelude)', 'code:(luma?lumaPrelude:fixed?colorPrelude(textured):prelude)').replace('buffers,format,fixed,textured});','buffers,format,fixed,textured,luma});')
Path('app/metal-pipeline.mjs').write_text(s)
s=Path('vgpu/fixed-two/metal-render.mjs').read_text().replace('    if(!pipe.fixed)check(source', '    if(!pipe.fixed&&!pipe.luma)check(source').replace('    if(!pipe.fixed)for(const input', '    if(!pipe.fixed&&!pipe.luma)for(const input')
s=s.replace('    if(pipe.textured){','''    if(pipe.luma){
      const t=this.target;
      check(source?.kind==='texture'&&source!==t&&source.mips===1&&
        (source.glass||['r8unorm','r16float'].includes(source.format)),'luma lookup table');
      if(!this.inputs.has(source))this.sync(source,false);
      this.inputs.add(source);
      if(!this.prior){
        this.prior=gpu.createTexture({size:[t.width,t.height],format:t.format,
          usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING});
        this.scratch.push(this.prior);
      }
      copy(this.vertex,3,432,16);
      copy(this.fragment,1,0,8);
      this.cmd.sampler??=gpu.createSampler({minFilter:'linear',magFilter:'linear'});
      entries.push({binding:1,resource:source.handle.createView()},
        {binding:2,resource:this.cmd.sampler},{binding:3,resource:this.prior.createView()});
    }else if(pipe.textured){''')
a=s.index('    const pass=this.encoder.beginRenderPass')
b=s.index('    if(this.color.storeOp',a)
s=s[:a]+'''    const begin=attachment=>this.encoder.beginRenderPass({colorAttachments:[attachment]});
    let pass=begin(this.prior?{...this.color,storeOp:'store'}:this.color);
    let copies=0;
    const bind=d=>{
      pass.setPipeline(d.pipe.pipeline);pass.setBindGroup(0,d.bind);
      d.vertices.forEach(([buffer,offset],i)=>pass.setVertexBuffer(i,buffer,offset));
      if(d.viewport)pass.setViewport(...d.viewport);
      if(d.scissor)pass.setScissorRect(...d.scissor);
      if(d.index)pass.setIndexBuffer(d.index.buffer,d.index.format,d.index.offset,d.index.size);
    };
    for(const d of this.draws){
      if(d.pipe.luma){
        // A draw may contain overlapping triangles. Capture before each
        // primitive so later triangles can read the previous result.
        const {width,height,handle}=this.target;
        check(d.instances===1&&d.count%3===0&&(copies+=d.count/3)<=32,'framebuffer fetch limit');
        for(let i=0;i<d.count;i+=3){
          pass.end();
          this.encoder.copyTextureToTexture({texture:handle},{texture:this.prior},[width,height]);
          pass=begin({...this.color,loadOp:'load',storeOp:'store'});
          bind(d);
          if(d.index)pass.drawIndexed(3,1,i,d.index.base,d.firstInstance);
          else pass.draw(3,1,d.start+i,d.firstInstance);
        }
      }else{
        bind(d);
        if(d.index)pass.drawIndexed(d.count,d.instances,0,d.index.base,d.firstInstance);
        else pass.draw(d.count,d.instances,d.start,d.firstInstance);
      }
    }
    pass.end();
'''+s[b:]
Path('app/metal-render.mjs').write_text(s)
