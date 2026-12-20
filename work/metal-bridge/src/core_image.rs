// SPDX-License-Identifier: GPL-3.0-or-later
//! The Core Image runtime links this kernel on demand. Only the matching
//! program can use this uniform layout, even when another has the same name.
use super::*;
pub(super) const NAMES: [&str; 8] = [
    "ci_clampRect_premul_srgb_to_linear_unpremul_swizzle_argb",
    "ci_asgDownH_affine_nearest",
    "ci_affine_clamp_to_alpha_premul_linear_to_srgb_unpremul_asgDownV_nearest",
    "ci_premul_srgb_to_linear_unpremul",
    "ci_betterDown2",
    "ci_affine_clampRect_blendWithMaskB0_srgb_noop_premul_srgb_to_linear_unpremul",
    "ci_affine_clamp_to_alpha_premul_linear_to_srgb_unpremul_blendWithMaskB0_affine_premul_srgb_to_linear_unpremul",
    "ci_maskedVariableBlur_affine",
];

pub(super) fn name(profile: usize) -> Option<&'static str> {
    match profile {
        145..=147 => Some(NAMES[profile - 145]),
        150..=154 => Some(NAMES[profile - 147]),
        _ => None,
    }
}

pub(super) fn lower(e: &air::Entry, profile: usize, bytes: &[u8]) -> Result<(String, u32)> {
    let (size, tag, params, prefix, body) = match profile {
        145 => (9616, 16755809507528984046, 5, "", CONVERT.to_owned()),
        146 => (
            11248,
            8897997405845435334,
            5,
            "",
            downsample(0, 7, "let result=acc/total;"),
        ),
        147 => (
            13312,
            12422647179581811450,
            5,
            "",
            downsample(1, 5, TO_SRGB),
        ),
        150 => (8864, 16920118182121522505, 5, "", SRGB_TO_LINEAR.to_owned()),
        151 => (8224, 10229076040183432327, 5, "", BETTER_DOWN2.to_owned()),
        152 => (
            10176,
            281182649725606583,
            7,
            "",
            BLEND_MASK_CLAMP.to_owned(),
        ),
        153 => (
            11008,
            17609702228601641711,
            7,
            "",
            BLEND_MASK_AFFINE_SRGB.to_owned(),
        ),
        154 => (
            13728,
            11513333632608750229,
            19,
            MASKED_BLUR_HELPERS,
            MASKED_BLUR_BODY.to_owned(),
        ),
        _ => return Err("unknown Core Image function"),
    };
    if !matches!(e.ep.stage, air::abi::Stage::Kernel { .. })
        || e.ep.params.len() != params
        || !tile::matches_air(bytes, size, tag)
    {
        return Err("unsupported Core Image conversion");
    }
    Ok((prefix.to_owned() + START + &body + END, 0))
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

const SRGB_TO_LINEAR: &str = r#"
  let v=vec3f(coord,1.0);
  let uv=vec2f(dot(v,bitcast<vec4f>(metalData[5]).xyz),dot(v,bitcast<vec4f>(metalData[6]).xyz));
  let s=sampleSource(uv);
  let rgb=s.xyz/max(s.w,0.00001);
  let a=abs(rgb);
  let power=pow(a*0.947867274+0.0521327,vec3f(2.4));
  let linear=sign(rgb)*select(a*0.07739938,power,a>=vec3f(0.04045));
  let result=vec4f(linear*s.w,s.w);
"#;

const BETTER_DOWN2: &str = r#"
  let m0=bitcast<vec4f>(metalData[5]).xyz;
  let m1=bitcast<vec4f>(metalData[6]).xyz;
  let p2=coord*2.0;
  let pA=vec3f(p2+vec2f(0.0,1.0),1.0);
  let pB=vec3f(p2+vec2f(0.0,-1.0),1.0);
  let pC=vec3f(p2+vec2f(1.0,0.0),1.0);
  let pD=vec3f(p2+vec2f(-1.0,0.0),1.0);
  let sA=sampleSource(vec2f(dot(pA,m0),dot(pA,m1)));
  let sB=sampleSource(vec2f(dot(pB,m0),dot(pB,m1)));
  let sC=sampleSource(vec2f(dot(pC,m0),dot(pC,m1)));
  let sD=sampleSource(vec2f(dot(pD,m0),dot(pD,m1)));
  let result=((sB+sA)+sC+sD)*0.25;
"#;

const BLEND_MASK_CLAMP: &str = r#"
  let rect=bitcast<vec4f>(metalData[5]);
  let v=vec3f(min(max(coord,rect.xy),rect.zw),1.0);
  let uv0=vec2f(dot(v,bitcast<vec4f>(metalData[6]).xyz),dot(v,bitcast<vec4f>(metalData[7]).xyz));
  let s0=sampleSource0(uv0);
  let uv1=vec2f(dot(v,bitcast<vec4f>(metalData[9]).xyz),dot(v,bitcast<vec4f>(metalData[10]).xyz));
  let s1=sampleSource1(uv1);
  let rgb=s1.xyz/max(s1.w,0.00001);
  let a=abs(rgb);
  let power=pow(a*0.947867274+0.0521327,vec3f(2.4));
  let linear=sign(rgb)*select(a*0.07739938,power,a>=vec3f(0.04045));
  let mask=vec4f(linear*s1.w,s1.w);
  let result=vec4f(mask.y)*s0;
"#;

const BLEND_MASK_AFFINE_SRGB: &str = r#"
  let v0=vec3f(coord,1.0);
  let c1=vec2f(dot(v0,bitcast<vec4f>(metalData[5]).xyz),dot(v0,bitcast<vec4f>(metalData[6]).xyz));
  let v1=vec3f(c1,1.0);
  let uv1=vec2f(dot(v1,bitcast<vec4f>(metalData[10]).xyz),dot(v1,bitcast<vec4f>(metalData[11]).xyz));
  let s1=sampleSource1(uv1);
  let rgb1=s1.xyz/max(s1.w,0.00001);
  let a1=abs(rgb1);
  let lin1=sign(rgb1)*select(a1*0.07739938,pow(a1*0.947867274+0.0521327,vec3f(2.4)),a1>=vec3f(0.04045));
  let mask=vec4f(lin1*s1.w,s1.w);
  let uv0=vec2f(dot(v0,bitcast<vec4f>(metalData[7]).xyz),dot(v0,bitcast<vec4f>(metalData[8]).xyz));
  let s0=sampleSource0(uv0);
  let color=vec4f(mask.y)*s0;
  let rgb2=color.xyz/max(color.w,0.00001);
  let a2=abs(rgb2);
  let srgb=sign(rgb2)*select(a2*12.92,pow(a2,vec3f(0.416666687))*1.055-0.055,a2>=vec3f(0.0031308));
  let result=min(max(vec4f(srgb*color.w,color.w),vec4f(0.0)),vec4f(color.w));
"#;

const MASKED_BLUR_HELPERS: &str = r#"
fn ciAff(base:u32,p:vec2f)->vec2f {
  let v=vec3f(p,1.0);
  return vec2f(dot(v,bitcast<vec4f>(metalData[base]).xyz),dot(v,bitcast<vec4f>(metalData[base+1u]).xyz));
}
fn ciSampleByIdx(idx:i32,uv:vec2f)->vec4f {
  switch(idx){
    case 1: { return sampleSource1(uv); }
    case 2: { return sampleSource2(uv); }
    case 3: { return sampleSource3(uv); }
    case 4: { return sampleSource4(uv); }
    case 5: { return sampleSource5(uv); }
    case 6: { return sampleSource6(uv); }
    default: { return sampleSource7(uv); }
  }
}
fn ciBicubicLevel(lvl:i32,coord:vec2f)->vec4f {
  let base=11u+u32(lvl)*4u;
  if(lvl<=0){return sampleSource1(ciAff(11u,coord));}
  let s=exp2(-f32(lvl));
  let tc=coord*s-vec2f(0.5);
  let fl=floor(tc);
  let f=tc-fl;
  let omf=(fl-tc)+vec2f(1.0);
  let omf2=omf*omf;
  let omf3=omf2*omf;
  let halfOmf=omf*0.5;
  let g0=(halfOmf+vec2f(0.166666672))+halfOmf*omf;
  let w0=g0-omf3*0.333333343;
  let w1=vec2f(1.0)-w0;
  let t0=(fl-vec2f(0.5))+(g0-omf3*0.5)/w0;
  let t1=(fl+vec2f(1.5))+((f*f*0.166666672)*f)/w1;
  let idx=lvl+1;
  let c00=ciSampleByIdx(idx,ciAff(base,vec2f(t0.x,t0.y)))*(w0.x*w0.y);
  let c10=ciSampleByIdx(idx,ciAff(base,vec2f(t1.x,t0.y)))*(w1.x*w0.y);
  let c01=ciSampleByIdx(idx,ciAff(base,vec2f(t0.x,t1.y)))*(w0.x*w1.y);
  let c11=ciSampleByIdx(idx,ciAff(base,vec2f(t1.x,t1.y)))*(w1.x*w1.y);
  return ((c10+c00)+c01)+c11;
}
"#;

const MASKED_BLUR_BODY: &str = r#"
  let mask=clamp(sampleSource0(ciAff(7u,coord)).y,0.0,1.0);
  let radius=bitcast<f32>(metalData[39].x);
  let lod=max(log2(max(radius*1.333333373*mask,1e-20)),0.0);
  let lvlF=floor(lod);
  let lo=clamp(i32(lvlF),0,6);
  let hi=min(lo+1,6);
  let frac=lod-lvlF;
  let cLo=ciBicubicLevel(lo,coord);
  var cHi=cLo;
  if(lo!=hi&&frac>0.0){cHi=ciBicubicLevel(hi,coord);}
  let result=mix(cLo,cHi,vec4f(frac));
"#;
