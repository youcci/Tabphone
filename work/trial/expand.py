from pathlib import Path
p=Path('metal-bridge/src/core_image.rs')
s=p.read_text()
a=s.index('pub(super) const NAME')
b=s.index('// Keep')
c=s.index('fn airImage')
d=s.index('  let rect=')
e=s.index('  var dst=')
head=s[c:d]
tail=s[e:].replace('vec4f(linear*argb.w,argb.w)','result')
p.write_text(s[:a]+'''pub(super) const NAMES: [&str; 2] = [
    "ci_clampRect_premul_srgb_to_linear_unpremul_swizzle_argb",
    "ci_asgDownH_affine_nearest",
];

pub(super) fn lower(e: &air::Entry, profile: usize, bytes: &[u8]) -> Result<(String, u32)> {
    let (size, tag, body)=match profile{
        145=>(9616,16755809507528984046,CONVERT),
        146=>(11248,8897997405845435334,DOWN_H),
        _=>return Err("unknown Core Image function"),
    };
    if !matches!(e.ep.stage, air::abi::Stage::Kernel { .. })
        || e.ep.params.len() != 5
        || !tile::matches_air(bytes, size, tag)
    {
        return Err("unsupported Core Image conversion");
    }
    Ok((START.to_owned()+body+END, 0))
}

const START:&str=r#"
'''+head+'''  let coord=q+(0.5-halfStep);
"#;
const END:&str=r#"
'''+tail+'\n'+s[b:c]+s[d:e].replace('q+(0.5-halfStep)','coord')+'''  let result=vec4f(linear*argb.w,argb.w);
"#;

// Twelve samples along the guest's affine step. The AIR uses a sinc
// windowed by the fourth power of cosine and normalizes by the weight sum.
const DOWN_H:&str=r#"
  let axis=0u;
  let step=bitcast<vec4f>(metalData[11]);
  let phase=bitcast<f32>(metalData[12].x);
  let center=coord*step.xy;
  var start=center;
  start[axis]=floor(center[axis]-0.5)+0.5;
  var acc=vec4f(0);
  var total=0.0;
  for(var i=-5;i<=6;i++){
    let samplePos=start+f32(i)*step.zw;
    let dist=abs((samplePos[axis]-center[axis])/step[axis]+phase);
    if(dist>=3.0){continue;}
    var weight=1.0;
    if(dist>=1e-6){
      let angle=dist*3.14159265;
      let c=cos(dist*0.39269908);
      weight=(c*c)*(c*c)*sin(angle)/angle;
    }
    let v=vec3f(samplePos,1);
    let uv=vec2f(dot(v,bitcast<vec4f>(metalData[7]).xyz),dot(v,bitcast<vec4f>(metalData[8]).xyz));
    acc+=weight*sampleSource(uv);
    total+=weight;
  }
  let result=acc/total;
"#;
''')
p=Path('metal-bridge/src/lib.rs')
s=p.read_text().replace('145 if params.is_empty() => core_image::NAME,','145..=146 if params.is_empty() => core_image::NAMES[profile-145],').replace('if profile == 145 {','if (145..=146).contains(&profile) {').replace('core_image::lower(&e, f.bitcode)','core_image::lower(&e, profile, f.bitcode)')
p.write_text(s)
p=Path('app/metal-compute.mjs')
s=p.read_text().replace('    else if(luma)profile=luma;',"""    else if(name==='ci_asgDownH_affine_nearest')profile=146;
    else if(luma)profile=luma;""").replace('code,limit,luma,tile:', 'code,limit,luma,uniformBytes:profile===146?196:128,tile:')
s=s.replace('  const declarations=addressWGSL+', '  const grid=Math.ceil(kernel.uniformBytes/16);\n  const declarations=addressWGSL+').replace('array<vec4u,9>', 'array<vec4u,${grid+1}>').replace('metalData[8]', 'metalData[${grid}]')
s=s.replace('this.reserve(144);','const bytes=this.kernel.uniformBytes,grid=Math.ceil(bytes/16)*16;\n    this.reserve(grid+16);').replace('size:144,usage:', 'size:grid+16,usage:').replace('writeBuffer(uniform,128,','writeBuffer(uniform,grid,').replace('this.get(id,at,128),at,uniform,0,128','this.get(id,at,bytes),at,uniform,0,bytes')
p.write_text(s)
