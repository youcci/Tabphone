from pathlib import Path
src=Path('vgpu/fixed-one/metal-pipeline.mjs').read_text()
s=src.replace('const colorPrelude=`','const colorPrelude=textured=>`')
s=s.replace('  @location(0) @interpolate(linear, center) color:vec4f','''  @location(0) @interpolate(linear, center) color:vec4f,
  @location(1) @interpolate(linear, center) uv:vec2f''')
s=s.replace('@vertex fn vs(@location(0) p:vec4f,','''@group(0) @binding(1) var sourceTexture:texture_2d<f32>;
@group(0) @binding(2) var imageSampler:sampler;
@vertex fn vs(@location(0) p:vec4f,''')
s=s.replace('  return airColor(quantizeToF16(v.color));', '''  return ${textured?'airTextured(quantizeToF16(v.color),v.uv)':'airColor(quantizeToF16(v.color))'};''')
s=s.replace('    const gpu=cmd.gpu;', '''    const textured=fixed&&frag.includes('fn airTextured(');
    if(fixed)check(textured===vert.includes('.uv='),'mismatched stage varyings');
    const gpu=cmd.gpu;''')
s=s.replace('code:(fixed?colorPrelude:prelude)', 'code:(fixed?colorPrelude(textured):prelude)').replace('buffers,format,fixed});','buffers,format,fixed,textured});')
s=s.replace("cmd.log('Translated guest vertex and fragment pair '+vs+' + '+fs);", "cmd.log('Translated guest vertex and fragment pair '+vs+' + '+fs+(textured?' (textured)':''));")
s+="""
// MTLSamplerDescriptor values from the guest. The RGFX sampler-state
// completion carries the guest-owned identity, never a native GPU pointer.
export function sampler(cmd,id,v,seq){
  check((v.byteLength===72||(v.byteLength===80&&!u32(v,72)&&!u32(v,76)))&&
    (u32(v,68)&3)===1&&!u32(v,52)&&u32(v,56)===1,'unsupported sampler');
  const filter=['nearest','linear'],address=['clamp-to-edge',null,'repeat','mirror-repeat'];
  const minFilter=filter[u32(v,24)],magFilter=filter[u32(v,28)],mips=u32(v,32);
  const addressModeU=address[u32(v,36)],addressModeV=address[u32(v,40)];
  check(minFilter&&magFilter&&mips<=2&&addressModeU&&addressModeV,'sampler modes');
  const lodMinClamp=mips?v.getFloat32(60,true):0,lodMaxClamp=mips?v.getFloat32(64,true):0;
  check(Number.isFinite(lodMaxClamp)&&lodMinClamp>=0&&lodMinClamp<=lodMaxClamp,'sampler LOD');
  const state=cmd.gpu.createSampler({addressModeU,addressModeV,minFilter,magFilter,
    mipmapFilter:mips===2?'linear':'nearest',lodMinClamp,lodMaxClamp});
  cmd.objects.set(id,{kind:'sampler',state,size:0});
  const reply=event(1028,seq,32);
  view(reply).setBigUint64(24,BigInt(id),true);
  return reply;
}
"""
Path('app/metal-pipeline.mjs').write_text(s)
s=Path('vgpu/fixed-one/metal-commands.mjs').read_text().replace('uploadLibrary,texture,pipeline','uploadLibrary,texture,pipeline,sampler').replace('    if(op===525)', '    if(op===522)return sampler(this,id,v,seq);\n    if(op===525)')
Path('app/metal-commands.mjs').write_text(s)
s=Path('vgpu/fixed-one/metal-render.mjs').read_text().replace('    this.inputs=new Set();','    this.inputs=new Set();this.samplers=new Map();')
s=s.replace('      case 4100:', '''      case 4163:
        check(q(0)+q(1)<=16&&v.byteLength===16+8*q(1),'sampler binding');
        for(let i=0;i<q(1);i++)this.samplers.set(q(0)+i,obj(2+i));
        break;
      case 4100:''')
s=s.replace('    if(!pipe.fixed){\n      copy(this.fragment', '''    if(pipe.textured){
      const sampler=this.samplers.get(0);
      check(sampler?.kind==='sampler'&&source?.kind==='texture'&&source!==this.target,'sampled color inputs');
      if(!this.inputs.has(source))this.sync(source,false);
      this.inputs.add(source);
      copy(this.vertex,3,432,16);
      copy(this.fragment,2,0,4);
      entries.push({binding:1,resource:source.handle.createView()},{binding:2,resource:sampler.state});
    }else if(!pipe.fixed){
      copy(this.fragment''')
Path('app/metal-render.mjs').write_text(s)
