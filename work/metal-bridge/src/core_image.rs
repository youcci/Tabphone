// SPDX-License-Identifier: GPL-3.0-or-later
//! The Core Image runtime links this kernel on demand. Only the matching
//! program can use this uniform layout, even when another has the same name.
use super::*;
pub(super) const NAMES: [&str; 3] = [
    "ci_clampRect_premul_srgb_to_linear_unpremul_swizzle_argb",
    "ci_asgDownH_affine_nearest",
    "ci_affine_clamp_to_alpha_premul_linear_to_srgb_unpremul_asgDownV_nearest",
];

pub(super) fn lower(e: &air::Entry, profile: usize, bytes: &[u8]) -> Result<(String, u32)> {
    let (size, tag, body) = match profile {
        145 => (9616, 16755809507528984046, CONVERT.to_owned()),
        146 => (
            11248,
            8897997405845435334,
            downsample(0, 7, "let result=acc/total;"),
        ),
        147 => (13312, 12422647179581811450, downsample(1, 5, TO_SRGB)),
        _ => return Err("unknown Core Image function"),
    };
    if !matches!(e.ep.stage, air::abi::Stage::Kernel { .. })
        || e.ep.params.len() != 5
        || !tile::matches_air(bytes, size, tag)
    {
        return Err("unsupported Core Image conversion");
    }
    Ok((START.to_owned() + &body + END, 0))
}

const START: &str = r#"
fn airImage(gid:vec2u) {
  let origin=bitcast<vec4f>(metalData[0]);
  let scale=bitcast<vec4f>(metalData[4]);
  if(any(gid>=vec2u(scale.zw))){return;}
  let halfStep=0.5*scale.xy;
  let p=vec3f(origin.xy+halfStep+vec2f(gid)*scale.xy,1.0);
  let q=vec2f(dot(p,bitcast<vec4f>(metalData[1]).xyz),dot(p,bitcast<vec4f>(metalData[2]).xyz));
  let coord=q+(0.5-halfStep);
"#;
const END: &str = r#"
  var dst=vec2u(origin.xy)+gid;
  if(origin.w<0.0){dst.y=u32(f32(dst.y)-1.0-(origin.w+2.0*f32(gid.y)));}
  if(all(dst<textureDimensions(destination))){
    textureStore(destination,dst,result);
  }
}
"#;

// Keep the signed transfer function for extended color. The AIR first
// swizzles a sample to ARGB, divides by the last component and then
// premultiplies the linear result. Negative output height flips the rows.
const CONVERT: &str = r#"
  let rect=bitcast<vec4f>(metalData[5]);
  let v=vec3f(min(max(coord,rect.xy),rect.zw),1.0);
  let uv=vec2f(dot(v,bitcast<vec4f>(metalData[6]).xyz),dot(v,bitcast<vec4f>(metalData[7]).xyz));
  let argb=sampleSource(uv).argb;
  let rgb=argb.xyz/max(argb.w,0.00001);
  let a=abs(rgb);
  let power=pow(a*0.947867274+0.0521327,vec3f(2.4));
  let linear=sign(rgb)*select(a*0.07739938,power,a>=vec3f(0.04045));
  let result=vec4f(linear*argb.w,argb.w);
"#;

// Twelve samples along the guest's affine step. The AIR uses a sinc
// windowed by the fourth power of cosine and normalizes by the weight sum.
fn downsample(axis: u32, base: u32, output: &str) -> String {
    format!("let axis={axis}u;let base={base}u;") + DOWNSAMPLE + output
}
const DOWNSAMPLE: &str = r#"
  let step=bitcast<vec4f>(metalData[base+4u]);
  let phase=bitcast<f32>(metalData[base+5u].x);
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
    let uv=vec2f(dot(v,bitcast<vec4f>(metalData[base]).xyz),dot(v,bitcast<vec4f>(metalData[base+1u]).xyz));
    acc+=weight*sampleSource(uv);
    total+=weight;
  }
"#;

const TO_SRGB: &str = r#"
  let color=acc/total;
  let rgb=color.xyz/max(color.w,0.00001);
  let a=abs(rgb);
  let power=pow(a,vec3f(0.41666667))*1.055-0.055;
  let srgb=sign(rgb)*select(a*12.92,power,a>=vec3f(0.0031308));
  let result=min(max(vec4f(srgb*color.w,color.w),vec4f(0)),vec4f(color.w));
"#;
