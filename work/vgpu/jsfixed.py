from pathlib import Path
src=Path('vgpu/no-fixed/metal-pipeline.mjs').read_text()
s=src.replace('const formats=new Map([','''const colorPrelude=`
struct AirVertex {
  @builtin(position) position:vec4f,
  @location(0) @interpolate(linear, center) color:vec4f
}
@group(0) @binding(0) var<uniform> metalData:array<vec4u,29>;
@vertex fn vs(@location(0) p:vec4f,@location(1) uv:vec2f,@location(2) st:vec2f,@location(3) c:vec4f)->AirVertex {
  return airVertex(p,uv,st,quantizeToF16(c));
}
@fragment fn fs(v:AirVertex)->@location(0) vec4f {
  return airColor(quantizeToF16(v.color));
}
`;
const formats=new Map([''').replace("new Map([[29,'float32x2'],[31,'float32x4']])","new Map([[9,'unorm8x4'],[25,'float16x2'],[27,'float16x4'],[29,'float32x2'],[30,'float32x3'],[31,'float32x4']])")
s=s.replace('function compile(api,lib,profile){','''function compile(api,lib,profile,constants=new Uint8Array()){
  const specialized=constants.length>0;''')
s=s.replace('  if(lib.entries.has(profile))', '  if(!specialized&&lib.entries.has(profile))')
s=s.replace('  const ptr=api.reserve(lib.size);','  const ptr=api.reserve(lib.size+constants.length);')
s=s.replace('  const n=api.compile(profile);\n  check(n>0&&n<=262144,\'unsupported AIR program \'+profile);', '''  if(specialized)new Uint8Array(api.memory.buffer,ptr+lib.size,constants.length).set(constants);
  const n=api.compile_with_constants(profile,constants.length);
  if(n<0&&n>=-80)throw Error('AIR '+profile+' '+new TextDecoder().decode(new Uint8Array(api.memory.buffer,api.result(),-n)));
  check(n>0&&n<=262144,'unsupported AIR program '+profile);''')
s=s.replace('  lib.entries.set(profile,code);','  if(!specialized)lib.entries.set(profile,code);')
s=s.replace('    if(vs!==vertex||profile<0){',"""    const fixed=vs==='fixed_vert_lph_spc'&&fs==='fixed_frag_lph_cph';
    if(!fixed&&(vs!==vertex||profile<0)){""")
s=s.replace("    check(format&&u32(v,96)===1&&u32(v,100)===1&&!u32(v,104)&&!u32(v,108)\n      &&!u32(v,68)&&!u32(v,76)&&!u32(v,132)&&u32(v,160)===15,'unsupported pipeline state');", """    const slots=u32(v,100);
    check(format&&u32(v,96)===1&&slots>=1&&slots<=8&&!u32(v,104)&&!u32(v,108)
      &&!u32(v,132)&&u32(v,160)===15&&u32(v,112)===4,'unsupported pipeline state');
    // Unused descriptors can carry the other two framebuffer formats.
    // The specialized program must only export color zero.
    for(let i=1;i<slots;i++)check(!u32(v,160+40*i),'multiple color writes');
    const params=p=>{
      const at=u32(v,p),n=u32(v,p+4);
      if(!n)return new Uint8Array();
      check(fixed&&n<=128&&at>=496&&at+40*n<=bytes.length,'function constants');
      return bytes.subarray(at,at+40*n);
    };""")
s=s.replace("    check(u32(v,84)>0&&u32(v,84)<=3&&u32(v,92)===3,'vertex layout');", """    const count=fixed?4:3;
    check(u32(v,84)>0&&u32(v,84)<=count&&u32(v,92)===count,'vertex layout');""")
s=s.replace('    for(let i=0;i<3;i++){', '    for(let i=0;i<count;i++){').replace("      check(b&&shaderLocation<3&&format,'vertex format');","      check(b&&shaderLocation<count&&format,'vertex format '+u32(v,p+4));")
s=s.replace(')),4);', ')),fixed?9:4,params(64));').replace(')),profile+5);', ')),fixed?10:profile+5,params(72));')
s=s.replace('code:prelude+vert+frag','code:(fixed?colorPrelude:prelude)+vert+frag').replace('bindings,buffers,format});','bindings,buffers,format,fixed});')
p=Path('app/metal-pipeline.mjs');p.write_text(s)
p=Path('app/metal-render.mjs')
s=Path('vgpu/no-fixed/metal-render.mjs').read_text().replace("""    check(pipe?.format===this.target.format&&source?.kind==='texture'""","""    check(pipe?.format===this.target.format,'target format');
    if(!pipe.fixed)check(source?.kind==='texture'""").replace('for(const input of [source,distance])','if(!pipe.fixed)for(const input of [source,distance])')
a=s.index('    copy(this.fragment')
b=s.index('    const vertices=',a)
s=s[:a]+"""    copy(this.vertex,2,368,64);
    const entries=[{binding:0,resource:{buffer:uniforms}}];
    if(!pipe.fixed){
      copy(this.fragment,1,0,320);copy(this.fragment,9,320,28);copy(this.fragment,6,352,4);
      copy(this.vertex,3,432,32);
      this.cmd.sampler??=gpu.createSampler({minFilter:'linear',magFilter:'linear'});
      entries.push({binding:1,resource:source.handle.createView()},
        {binding:2,resource:distance.handle.createView()},{binding:3,resource:this.cmd.sampler});
    }
    const bind=gpu.createBindGroup({layout:pipe.pipeline.getBindGroupLayout(0),entries});
"""+s[b:]
p.write_text(s)
