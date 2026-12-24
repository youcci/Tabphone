// SPDX-License-Identifier: GPL-3.0-or-later
//! RenderBox solid, image and gradient primitives for the pinned guest.
//! The parent validates AIR identity, stage and argument/output counts.
use super::{Result, air, state};

fn image_kind(selector: [u32; 4]) -> Result<u8> {
    match selector {
        [1115207, 131072, 63578 | 63568, 0] | [1115207, 163840, 63568, 0] | [1115207, 131072 | 1048576, 63603, 12] => Ok(0),
        [1115207, 131072, 1112074, 0] => Ok(1),
        [1115207, 1277952 | 1310720, 63568, 128] => Ok(2),
        [76546119, 1638400, 63603, 61] | [76546119, 1654784, 63603, 125] => Ok(3),
        [68157511, 1638400, 63603, 45] | [68157511, 1654784, 63603, 109] => Ok(4),
        [1048711, 131072, 63568, 0] => Ok(5),
        [1048711, 1245184, 64038, 132] => Ok(6),
        [1048647, 147456, 63603, 76] => Ok(7),
        [68157575, 1245184, 63603, 140] => Ok(8),
        [1048647, 131072, 63568, 0] | [1048647, 0, 64042, 4] => Ok(9),
        [1074790535, 163840, 63568, 0] => Ok(10),
        [1083179143, 163840, 63568, 16] => Ok(11),
        [1083179079 | 9437255, 163840, 63568, 16] => Ok(12),
        [1074790471, 163840, 63568, 0] => Ok(13),
        [1115207, 147456, 63603, 76] => Ok(14),
        [68224071, 131072, 1112074, 0] => Ok(15),
        [1639495, 131072 | 163840, 64030, 0] => Ok(16),
        [277872711, 0, 64042, 20] => Ok(17),
        [1048839, 131072, 64042, 4] => Ok(18),
        _ => Err("RenderBox image specialization"),
    }
}

pub(super) fn lower(e: &air::Entry, profile: usize, params: &[u8]) -> Result<(String, u32)> {
    let size = |n: usize| e.ep.params[n].ty.size;
    let code = match profile {
        171 if size(0) == Some(244) => {
            image_kind(state(params)?)?;
            ["const useTransform=true;", VERTEX].concat()
        }
        172 | 173 if size(3) == Some(244) => {
            let selector = state(params)?;
            let weight = if selector[1] == 1654784 {
                MASK_WEIGHT
            } else {
                OPACITY_WEIGHT
            };
            let out = match (profile, image_kind(selector)?) {
                (172, 0) => IMAGE_RGBA,
                (172, 1) => IMAGE_ALPHA,
                (173, 2) => IMAGE_DEPTH,
                (172, 3) if size(6) == Some(16384) => {
                    return Ok((
                        [
                            IMAGE_INPUT,
                            TRANSFER,
                            IMAGE_CONVERT,
                            IMAGE_MULTIPLY,
                            weight,
                            MULTIPLY_BLEND,
                        ]
                        .concat(),
                        0,
                    ));
                }
                (172, 4) => {
                    return Ok((
                        [IMAGE_INPUT, IMAGE_TINT, weight, MULTIPLY_BLEND].concat(),
                        0,
                    ));
                }
                (172, 5) => return Ok(([IMAGE_INPUT, EDGE, IMAGE_EDGE, IMAGE_RGBA].concat(), 0)),
                (173, 6) => return Ok(([IMAGE_INPUT, EDGE, IMAGE_EDGE, IMAGE_DEPTH].concat(), 0)),
                (172, 7) => return Ok(([IMAGE_INPUT, MASK, IMAGE_MASKED, IMAGE_RGBA].concat(), 0)),
                (173, 8) => {
                    return Ok((
                        [IMAGE_INPUT, EDGE, IMAGE_TINT, TINT_EDGE, IMAGE_DEPTH].concat(),
                        0,
                    ));
                }
                (172, 9) => return Ok(([IMAGE_INPUT, IMAGE_DIRECT, IMAGE_RGBA].concat(), 0)),
                (172, 10) => {
                    return Ok((
                        [IMAGE_INPUT, EDGE, LAYER_DIRECT, LAYER_EDGE, IMAGE_RGBA].concat(),
                        0,
                    ));
                }
                (172, 11) if size(6) == Some(16384) => {
                    return Ok((
                        [
                            IMAGE_INPUT,
                            EDGE,
                            TRANSFER,
                            IMAGE_CONVERT,
                            LAYER_EDGE,
                            IMAGE_RGBA,
                        ]
                        .concat(),
                        0,
                    ));
                }
                (172, 12) if size(6) == Some(16384) => {
                    return Ok((
                        [IMAGE_INPUT, TRANSFER, IMAGE_CONVERT, LAYER_FLAT, IMAGE_RGBA].concat(),
                        0,
                    ));
                }
                (172, 13) => {
                    return Ok((
                        [IMAGE_INPUT, LAYER_DIRECT, LAYER_FLAT, IMAGE_RGBA].concat(),
                        0,
                    ));
                }
                (172, 14) => {
                    return Ok((
                        [
                            IMAGE_INPUT,
                            MASK,
                            CLIPPED_SAMPLE,
                            IMAGE_CLIPPED_MASK,
                            IMAGE_RGBA,
                        ]
                        .concat(),
                        0,
                    ));
                }
                (172, 15) => {
                    return Ok((
                        [
                            IMAGE_INPUT,
                            CLIPPED_SAMPLE,
                            IMAGE_TINT,
                            CLIPPED_TINT,
                            IMAGE_ALPHA,
                        ]
                        .concat(),
                        0,
                    ));
                }
                (172, 16) => {
                    return Ok(([IMAGE_INPUT, BSPLINE_SAMPLE, IMAGE_RGBA].concat(), 0));
                }
                (172, 17) if size(6) == Some(16384) => {
                    return Ok((
                        [IMAGE_INPUT, TRANSFER, IMAGE_CONVERT_OPAQUE, IMAGE_RGBA].concat(),
                        0,
                    ));
                }
                (172, 18) => {
                    return Ok(([IMAGE_INPUT, ROUND_DISTANCE, IMAGE_ROUND, IMAGE_RGBA].concat(), 0));
                }
                _ => return Err("RenderBox image output"),
            };
            [IMAGE_INPUT, CLIPPED_SAMPLE, IMAGE, out].concat()
        }
        174 if size(0) == Some(84) && params.is_empty() => {
            ["const useTransform=false;", VERTEX].concat()
        }
        175 if size(2) == Some(92) && state(params)? == [133, 147456, 64038, 68] => {
            [MASK, EDGE, COVERAGE, COLOR].concat()
        }
        175 if size(2) == Some(92) && state(params)? == [69, 16384, 64038, 101] => {
            MIX_COLOR.to_string()
        }
        175 if size(2) == Some(92) && state(params)? == [18629, 131072, 64030, 0] => {
            ROUND_SOFT_COLOR.to_string()
        }
        176 if size(0) == Some(140) && params.is_empty() => {
            ["const useTransform=true;", VERTEX].concat()
        }
        177 if size(3) == Some(140) => match state(params)? {
            [1094, 0 | 32768, 63603, 12] => [GRADIENT, LINEAR].concat(),
            [25624646, 0, 64030 | 63568, 16] if size(6) == Some(16384) => {
                [GRADIENT, TRANSFER_B7, OKLAB_LINEAR].concat()
            }
            [8847430, 786432, 64030 | 63568, 16] | [8847430, 786432, 64042, 20]
                if size(4) == Some(108) && size(6) == Some(16384) =>
            {
                [GRADIENT, TRANSFER_B7, OKLAB_STOPS].concat()
            }
            [61870342, 180224, 63603, 76] => {
                [MASK, ROUND_DISTANCE, GRADIENT, CUBIC, ANGULAR_STROKE].concat()
            }
            [58720390, 147456, 63603, 76] | [58720390, 147456, 63568, 64] => {
                [MASK, EDGE, COVERAGE, GRADIENT, CUBIC, CUBIC_MASK].concat()
            }
            [58720326, 16384, 63603, 109] | [58720326, 16384, 63568, 97] => {
                [MASK, GRADIENT, CUBIC, CUBIC_MIX].concat()
            }
            _ => return Err("RenderBox gradient specialization"),
        },
        184 if size(3) == Some(140)
            && matches!(state(params)?, [58721350, 1245184 | 1310720, 63603, 140]) =>
        {
            [GRADIENT, CUBIC, CUBIC_DEPTH, IMAGE_DEPTH].concat()
        }
        186 if size(2) == Some(88) && state(params)? == [260, 1245184, 63603, 140] => {
            [ROUND_DISTANCE, ROUND_COVERAGE, ROUND_EDGE, IMAGE_DEPTH].concat()
        }
        186 if size(2) == Some(88) && state(params)? == [19716, 1409024, 63603, 142] => {
            [ROUND_DISTANCE, ROUND_COVERAGE, ROUND_INVERSE, IMAGE_DEPTH].concat()
        }
        _ => return Err("RenderBox primitive specialization"),
    };
    Ok((code, 0))
}

// Positions 4..7 are inset relative to the outside corners of a quad.
// The fill matrix uses transformed positions, while antialiasing uses
// the centered, aspect-corrected coordinates before that transform.
pub(super) const VERTEX: &str = r#"
@group(0) @binding(0) var<uniform> data:array<vec4u,32>;
struct Primitive {
  @builtin(position) pos:vec4f,
  @location(0) @interpolate(linear) local:vec2f,
  @location(1) @interpolate(linear) uv:vec2f,
}
fn halfColor(p:vec2u)->vec4h {
  return vec4h(vec2h(unpack2x16float(p.x)),vec2h(unpack2x16float(p.y)));
}
fn opacity()->f16 {return f16(unpack2x16float(data[21].x).x);}
@vertex fn vs(@builtin(vertex_index) n:u32)->Primitive{
  let id=n&65535u;
  let i=id&3u;
  let unit=bitcast<f32>(data[4].x);
  var p=vec2f(select(1.0,0.0,i==0u || i==3u),select(0.0,1.0,i>1u));
  if(id>3u){
    let delta=vec2f(bitcast<vec4f>(data[3])[i]);
    p+=select(delta,-delta,p>vec2f(0.5))/vec2f(unit,1);
  }
  let m=bitcast<vec4f>(data[0]);
  let q=fma(p.xx,m.xy,fma(p.yy,m.zw,bitcast<vec2f>(data[1].xy)));
  var uv=vec2f(0);
  if(useTransform){
    let a=bitcast<vec4f>(data[5]);
    let b=bitcast<vec4f>(data[6]);
    uv=fma(q.xx,a.yz,fma(q.yy,vec2f(a.w,b.x),b.yz));
  }
  let z=bitcast<f32>(data[4].y)*2.3283064365386963e-10;
  return Primitive(vec4f(q,z,1.0),(p-0.5)*vec2f(unit,1),uv);
}
"#;

// Metal filter 2 uses a Catmull-Rom footprint on 16-bit float and
// normalized images. Evaluate the polynomial in float. Hardware weights
// and rounding can differ from this reconstruction at fractional offsets.
pub(super) const IMAGE_INPUT: &str = r#"
@group(0) @binding(1) var imageSource:texture_2d<f32>;
@group(0) @binding(2) var imageSampler:sampler;
fn weights(t:f32)->vec4f {
  let t2=t*t;let t3=t*t2;
  return vec4f(-t+2*t2-t3,2-5*t2+3*t3,t+4*t2-3*t3,t3-t2)*0.5;
}
fn sourceSample(uv:vec2f,mode:u32)->vec4f {
  let size=vec2f(textureDimensions(imageSource));
  if(mode<2u){
    return textureSampleBias(imageSource,imageSampler,uv/select(size,vec2f(1),mode==1u),-0.25);
  }
  let p=clamp(uv*size-0.5,vec2f(-2),size+1.0);
  let origin=vec2i(floor(p))-1;
  let dx=weights(fract(p.x));let dy=weights(fract(p.y));
  var sum=vec4f(0);
  for(var j=0;j<4;j++){
    var row=vec4f(0);
    for(var i=0;i<4;i++){
      let tap=clamp(origin+vec2i(i,j),vec2i(0),vec2i(size)-1);
      row+=textureLoad(imageSource,tap,0)*dx[i];
    }
    sum+=row*dy[j];
  }
  return select(sum,saturate(sum),mode==3u);
}
"#;

const IMAGE_DIRECT: &str = r#"
fn texel(v:Primitive)->vec4h {
  return vec4h(sourceSample(v.uv,data[15].y))*opacity();
}
"#;
const CLIPPED_SAMPLE: &str = r#"
fn clippedSample(v:Primitive)->vec4h {
  let a=bitcast<vec4f>(data[23]);let b=bitcast<vec4f>(data[24]);
  let uv=clamp(v.uv,a.yz,vec2f(a.w,b.x));
  return vec4h(sourceSample(uv,data[15].y));
}
"#;
const IMAGE_CLIPPED_MASK: &str = r#"
fn texel(v:Primitive)->vec4h {
  let amount=f16(textureLoad(previous,vec2i(v.pos.xy),0).r)*opacity();
  return clippedSample(v)*amount;
}
"#;
const CLIPPED_TINT: &str = r#"
fn texel(v:Primitive)->vec4h {
  return tintSample(clippedSample(v))*opacity();
}
"#;
const IMAGE_MASKED: &str = r#"
fn texel(v:Primitive)->vec4h {
  let amount=f16(textureLoad(previous,vec2i(v.pos.xy),0).r)*opacity();
  return vec4h(sourceSample(v.uv,data[15].y))*amount;
}
"#;
const IMAGE_EDGE: &str = r#"
fn texel(v:Primitive)->vec4h {
  return vec4h(sourceSample(v.uv,data[15].y))*edgeAlpha(v);
}
"#;
const IMAGE_ROUND: &str = r#"
fn texel(v:Primitive)->vec4h {
  let edge=roundedDistance(v);
  let width=f16(fwidth(edge))*0.5h;
  let t=saturate((width-f16(edge))/(width+width));
  let amount=(t*t*fma(t,-2.0h,3.0h))*opacity();
  return vec4h(sourceSample(v.uv,data[15].y))*amount;
}
"#;
const IMAGE: &str = r#"
fn texel(v:Primitive)->vec4h {
  return clippedSample(v)*opacity();
}
"#;

// 4-tap quadratic B-spline image filter matching RenderBox selector 0x00190447.
const BSPLINE_SAMPLE: &str = r#"
fn bsplineSample(v:Primitive)->vec4h {
  let a=bitcast<vec4f>(data[23]);let b=bitcast<vec4f>(data[24]);
  let lo=a.yz;let hi=vec2f(a.w,b.x);
  let size=vec2f(textureDimensions(imageSource));
  let p=v.uv*size;
  let fl=floor(p);
  let f=vec2h(p-fl);
  let f2=f*f;
  let w=fma(f2,vec2h(-0.5h),vec2h(1.0h));
  let off=vec2f(((f-f2)+vec2h(0.5h))/w);
  let c0=clamp(fl-0.5+off,lo,hi);
  let c1=clamp(fl+1.5,lo,hi);
  let inv=vec2f(1.0)/size;
  let s00=vec4h(textureSampleBias(imageSource,imageSampler,c0*inv,0.0));
  let s10=vec4h(textureSampleBias(imageSource,imageSampler,vec2f(c1.x,c0.y)*inv,0.0));
  let s01=vec4h(textureSampleBias(imageSource,imageSampler,vec2f(c0.x,c1.y)*inv,0.0));
  let s11=vec4h(textureSampleBias(imageSource,imageSampler,c1*inv,0.0));
  let wx=vec4h(w.x);
  let r0=fma(wx,s00,fma(wx,-s10,s10));
  let r1=fma(wx,s01,fma(wx,-s11,s11));
  let wy=vec4h(w.y);
  return fma(wy,r0,fma(wy,-r1,r1));
}
fn texel(v:Primitive)->vec4h {
  return bsplineSample(v)*opacity();
}
"#;

const IMAGE_RGBA: &str = r#"
@fragment fn fs(v:Primitive)->@location(0) vec4f {return vec4f(texel(v));}
"#;

const IMAGE_ALPHA: &str = r#"
@fragment fn fs(v:Primitive)->@location(0) vec4f {return vec4f(f32(texel(v).a));}
"#;

// Each 4096-entry guest transfer table indexes the magnitude of the
// half-float by its upper twelve bits. Preserve the sign across lookup.
pub(super) const TRANSFER: &str = r#"
@group(0) @binding(5) var<storage,read> transfer:array<u32>;
fn convertChannel(x:f16,table:u32)->f16 {
  let bits=pack2x16float(vec2f(f32(x),0.0));
  let i=(bits&0x7fffu)>>3u;
  let pair=transfer[data[7].z+table+(i>>1u)];
  let value=(pair>>((i&1u)*16u))&0x7fffu;
  return f16(unpack2x16float(value|(bits&0x8000u)).x);
}
fn convertRGB(c:vec3h,table:u32)->vec3h {
  return vec3h(convertChannel(c.r,table),convertChannel(c.g,table),convertChannel(c.b,table));
}
"#;
const IMAGE_CONVERT: &str = r#"
fn convertSample(sampleColor:vec4h)->vec4h {
  let x=select(vec4h(0),vec4h(sampleColor.rgb/sampleColor.a,sampleColor.a),sampleColor.a>0.0010004043579101562h);
  let rgb=convertRGB(x.rgb,2048u);
  let r=vec3h(f16(unpack2x16float(data[26].w).y),vec2h(unpack2x16float(data[27].x)));
  let g=vec3h(vec2h(unpack2x16float(data[27].y)),f16(unpack2x16float(data[27].z).x));
  let b=vec3h(f16(unpack2x16float(data[27].z).y),vec2h(unpack2x16float(data[27].w)));
  let corrected=fma(rgb.bbb,b,fma(rgb.rrr,r,g*rgb.g));
  return vec4h(convertRGB(corrected,0u)*x.a,x.a);
}
"#;
const IMAGE_CONVERT_OPAQUE: &str = r#"
fn texel(v:Primitive)->vec4h {
  let sampleColor=vec4h(sourceSample(v.uv,data[15].y));
  let rgb=convertRGB(sampleColor.rgb,2048u);
  let r=vec3h(f16(unpack2x16float(data[26].w).y),vec2h(unpack2x16float(data[27].x)));
  let g=vec3h(vec2h(unpack2x16float(data[27].y)),f16(unpack2x16float(data[27].z).x));
  let b=vec3h(f16(unpack2x16float(data[27].z).y),vec2h(unpack2x16float(data[27].w)));
  let corrected=fma(rgb.bbb,b,fma(rgb.rrr,r,g*rgb.g));
  return vec4h(convertRGB(corrected,0u),sampleColor.a)*opacity();
}
"#;
const IMAGE_MULTIPLY: &str = r#"
fn tintSample(sampleColor:vec4h)->vec4h {
  return halfColor(vec2u(data[22].w,data[23].x))*convertSample(sampleColor);
}
"#;
const LAYER_DIRECT: &str = r#"
fn convertSample(x:vec4h)->vec4h {return x;}
"#;
const LAYER_FLAT: &str = r#"
fn texel(v:Primitive)->vec4h {
  let x=convertSample(vec4h(sourceSample(v.uv,data[15].y)));
  return select(vec4h(0),x,x.a>0.0h)*opacity();
}
"#;
const LAYER_EDGE: &str = r#"
fn texel(v:Primitive)->vec4h {
  let x=convertSample(vec4h(sourceSample(v.uv,data[15].y)));
  return select(vec4h(0),x,x.a>0.0h)*edgeAlpha(v);
}
"#;

const IMAGE_TINT: &str = r#"
fn tintSample(sampleColor:vec4h)->vec4h {
  return halfColor(vec2u(data[22].w,data[23].x))*sampleColor;
}
"#;
const TINT_EDGE: &str = r#"
fn texel(v:Primitive)->vec4h {
  let tinted=tintSample(vec4h(sourceSample(v.uv,data[15].y)));
  return tinted*edgeAlpha(v);
}
"#;
const MASK_WEIGHT: &str = r#"
@group(0) @binding(8) var previous:texture_2d<f32>;
fn weight(p:vec2i)->f16 {return f16(textureLoad(previous,p,0).r)*opacity();}
"#;
const OPACITY_WEIGHT: &str = "fn weight(p:vec2i)->f16 {return opacity();}";
const MULTIPLY_BLEND: &str = r#"
@group(0) @binding(3) var destination:texture_2d<f32>;
@fragment fn fs(v:Primitive)->@location(0) vec4f {
  let src=tintSample(vec4h(sourceSample(v.uv,data[15].y)));
  let dst=vec4h(textureLoad(destination,vec2i(v.pos.xy),0));
  let blend=fma(dst,src,fma(dst,vec4h(1.0h-src.a),src*(1.0h-dst.a)));
  let amount=weight(vec2i(v.pos.xy));
  if(amount==1.0h){return vec4f(blend);}
  return vec4f(mix(dst,blend,amount));
}
"#;

// Both color outputs are masked off in this specialization. The live
// output is R of the coverage attachment, with independent depth.
const IMAGE_DEPTH: &str = r#"
struct ImageDepth {
  @location(0) mask:vec2f,
  @builtin(frag_depth) z:f32,
}
@fragment fn fs(v:Primitive)->ImageDepth {
  let alpha=texel(v).a;
  let z=bitcast<f32>(data[20].y)+select(0.0,1.0,alpha<0.0010004043579101562h);
  return ImageDepth(vec2f(f32(alpha),0.0),z*2.3283064365386963e-10);
}
"#;

// The rounded primitive adjusts its corner distance before fwidth.
// The guest supplies half extents, radius, opacity and a second half
// coverage value following the 84-byte primitive globals.
const ROUND_DISTANCE: &str = r#"
fn roundedDistance(v:Primitive)->f32 {
  let delta=abs(v.local)-bitcast<vec2f>(data[17].zw);
  let p=max(delta,vec2f(0));
  let r=bitcast<f32>(data[18].x);
  let d=length(p);
  let lo=min(p.x,p.y);
  let hi=fma(max(0.0,r-d),0.25,max(p.x,p.y));
  let denom=dot(vec2f(lo,hi),vec2f(0.361,0.639));
  let q=select(0.0,lo/denom,denom!=0.0);
  let shape=(q*(q*q))*fma(q,fma(q,-0.538410008,1.34602499),-0.897350013);
  return min(max(delta.x,delta.y),0.0)+fma(shape,r,d)-r;
}
"#;
const ROUND_COVERAGE: &str = r#"
fn texel(v:Primitive)->vec4h {
  return vec4h(coverageValue(roundedDistance(v)));
}
"#;
const ROUND_INVERSE: &str = r#"
fn coverageValue(edge:f32)->f16 {
  let scale=unpack2x16float(data[20].w);
  let value=f16(saturate(fma(edge,scale.x,scale.y)));
  return 1.0h-(value*opacity())*f16(unpack2x16float(data[21].y).x);
}
"#;
const ROUND_EDGE: &str = r#"
fn coverageValue(edge:f32)->f16 {
  let width=f16(fwidth(edge))*0.5h;
  let t=saturate((width-f16(edge))/(width+width));
  let amount=t*t*fma(t,-2.0h,3.0h)*opacity();
  return amount*f16(unpack2x16float(data[21].y).x);
}
"#;
const MASK: &str = r#"
@group(0) @binding(8) var previous:texture_2d<f32>;
"#;

pub(super) const EDGE: &str = r#"
fn edgeAlpha(v:Primitive)->f16 {
  let delta=abs(v.local)-bitcast<vec2f>(data[17].zw);
  let edge=max(delta.x,delta.y);
  let radius=f16(fwidth(edge))*0.5h;
  let t=saturate((radius-f16(edge))/(radius+radius));
  let filterValue=t*t*fma(t,-2.0h,3.0h);
  return filterValue*opacity();
}
"#;

const COVERAGE: &str = r#"
fn coverage(v:Primitive)->f16 {
  return f16(textureLoad(previous,vec2i(v.pos.xy),0).r)*edgeAlpha(v);
}
"#;

const COLOR: &str = r#"
@fragment fn fs(v:Primitive)->@location(0) vec4f {
  return vec4f(coverage(v)*halfColor(data[21].yz));
}
"#;

const ROUND_SOFT_COLOR: &str = r#"
@fragment fn fs(v:Primitive)->@location(0) vec4f {
  let delta=abs(v.local)-bitcast<vec2f>(data[17].zw);
  let p=max(delta,vec2f(0.0));
  let r=bitcast<f32>(data[18].x);
  let d=length(p)+min(max(delta.x,delta.y),0.0)-r;
  let scale=unpack2x16float(data[20].w).x;
  let t=saturate(f16(scale*(-d))+0.5h);
  let s1=t*t*fma(t,-2.0h,3.0h);
  let s2=s1*s1*fma(s1,-2.0h,3.0h);
  return vec4f((s2*opacity())*halfColor(data[21].yz));
}
"#;

const MIX_COLOR: &str = r#"
@group(0) @binding(3) var destination:texture_2d<f32>;
@group(0) @binding(8) var previous:texture_2d<f32>;
@fragment fn fs(v:Primitive)->@location(0) vec4f {
  let p=vec2i(v.pos.xy);
  let amount=f16(textureLoad(previous,p,0).r)*opacity();
  return vec4f(mix(vec4h(textureLoad(destination,p,0)),halfColor(data[21].yz),amount));
}
"#;

const GRADIENT: &str = r#"
@group(0) @binding(6) var noise:texture_2d<f32>;
@group(0) @binding(4) var repeatLinear:sampler;
fn dither(v:Primitive,color:vec4h)->vec4h {
  let n=vec3h(textureSampleLevel(noise,repeatLinear,v.pos.xy/32.0,0).rgb);
  let off=fma(n,vec3h(0.007843017578125h),vec3h(-0.0039215087890625h));
  return vec4h(fma(off,color.aaa,color.rgb),color.a);
}
"#;

const LINEAR: &str = r#"
@fragment fn fs(v:Primitive)->@location(0) vec4f {
  let t=saturate(f16(v.uv.x));
  let color=mix(halfColor(data[23].zw),halfColor(data[24].xy),t);
  return vec4f(dither(v,color)*opacity());
}
"#;

const TRANSFER_B7: &str = r#"
@group(0) @binding(7) var<storage,read> transfer7:array<u32>;
fn convertChannel7(x:f16,table:u32)->f16 {
  let bits=pack2x16float(vec2f(f32(x),0.0));
  let i=(bits&0x7fffu)>>3u;
  let pair=transfer7[data[7].z+table+(i>>1u)];
  let value=(pair>>((i&1u)*16u))&0x7fffu;
  return f16(unpack2x16float(value|(bits&0x8000u)).x);
}
fn convertRGB7(c:vec3h,table:u32)->vec3h {
  return vec3h(convertChannel7(c.r,table),convertChannel7(c.g,table),convertChannel7(c.b,table));
}
"#;

const OKLAB_LINEAR: &str = r#"
@group(0) @binding(5) var<storage,read> stops:array<u32>;
fn stopColor(i:u32)->vec4h {
  return halfColor(vec2u(stops[i],stops[i+1u]));
}
fn oklabFinish(v:Primitive,c:vec4h)->vec4f {
  let lms=c.rgb;
  let lms3=lms*(lms*lms);
  let colR=vec3h(4.078125h,-1.2685546875h,-0.0041961669921875h);
  let colG=vec3h(-3.30859375h,2.609375h,-0.70361328125h);
  let colB=vec3h(0.23095703125h,-0.34130859375h,1.7080078125h);
  let lin=fma(vec3h(lms3.b),colB,fma(vec3h(lms3.r),colR,vec3h(lms3.g)*colG));
  let color=vec4h(convertRGB7(lin,0u),c.a);
  return vec4f(dither(v,color)*opacity());
}
@fragment fn fs(v:Primitive)->@location(0) vec4f {
  let scaled=saturate(f16(v.uv.x))*f16(unpack2x16float(data[24].z).x);
  let base=data[15].z;
  if(!(scaled>=0.0h && scaled<32768.0h)){return vec4f(0);}
  let i=base+u32(scaled)*2u;
  if(i+3u>=arrayLength(&stops)){return vec4f(0);}
  return oklabFinish(v,mix(stopColor(i),stopColor(i+2u),fract(scaled)));
}
"#;

const OKLAB_STOPS: &str = r#"
@group(0) @binding(5) var<storage,read> stops:array<u32>;
fn stopColor(i:u32)->vec4h {
  return halfColor(vec2u(stops[i],stops[i+1u]));
}
fn oklabFinish(v:Primitive,c:vec4h)->vec4f {
  let lms=c.rgb;
  let lms3=lms*(lms*lms);
  let colR=vec3h(4.078125h,-1.2685546875h,-0.0041961669921875h);
  let colG=vec3h(-3.30859375h,2.609375h,-0.70361328125h);
  let colB=vec3h(0.23095703125h,-0.34130859375h,1.7080078125h);
  let lin=fma(vec3h(lms3.b),colB,fma(vec3h(lms3.r),colR,vec3h(lms3.g)*colG));
  let color=vec4h(convertRGB7(lin,0u),c.a);
  return vec4f(dither(v,color)*opacity());
}
@fragment fn fs(v:Primitive)->@location(0) vec4f {
  let x=saturate(f16(v.uv.x));
  let base=data[15].z;
  var rem=i32(data[24].z>>16u);
  if(rem>=32768){rem-=65536;}
  var idx=0u;
  var u=0.0h;
  if(base+7u>=arrayLength(&stops)){return vec4f(0);}
  loop {
    let ab=vec2h(unpack2x16float(stops[base+idx*4u]));
    u=saturate(fma(x,ab.x,ab.y));
    if(u<1.0h || rem<=1 || base+(idx+1u)*4u+7u>=arrayLength(&stops)){break;}
    idx+=1u;
    rem-=1;
  }
  let p=base+idx*4u;
  return oklabFinish(v,mix(stopColor(p+2u),stopColor(p+6u),u));
}
"#;

const CUBIC: &str = r#"
@group(0) @binding(5) var<storage,read> stops:array<u32>;
fn coefficient(i:u32)->vec4h {
  return halfColor(vec2u(stops[i],stops[i+1u]));
}
fn ramp(t:f16)->vec4h {
  let scaled=saturate(t)*f16(unpack2x16float(data[24].z).x);
  let groups=data[15].z;
  if(!(scaled>=0.0h && scaled<32768.0h)){return vec4h(0);}
  let i=groups+u32(scaled)*8u;
  if(i+7u>=arrayLength(&stops)){return vec4h(0);}
  let f=vec4h(fract(scaled));
  let k=fma(f,coefficient(i+6u),coefficient(i+4u));
  return fma(f,fma(f,k,coefficient(i+2u)),coefficient(i));
}
"#;
// Match the angular gradient's polynomial and wrap point. atan2 differs
// around signed zero and at the seam where the gradient starts.
const ANGULAR_STROKE: &str = r#"
fn angular(p:vec2f)->f16 {
  let signedY=bitcast<f32>((bitcast<u32>(p.x)&0x80000000u)|(bitcast<u32>(p.y)&0x7fffffffu));
  let u=(p.x-signedY)/max(0.0001,abs(p.x)+abs(p.y));
  let s=u*u;
  let k=fma(fma(fma(s,-0.01234100759,0.08661587536),s,-0.282274455),s,0.992956102);
  let raw=fma(k,u,select(-0.785398185,-2.356194496,p.x<0.0));
  let a=select(-raw,raw,p.y<0.0);
  let angle=select(a,a+6.28318548,a<bitcast<f32>(data[23].x));
  return f16(saturate(fma(angle,0.15915493667,bitcast<f32>(data[22].w))));
}
@fragment fn fs(v:Primitive)->@location(0) vec4f {
  let edge=abs(roundedDistance(v))-bitcast<f32>(data[20].z);
  let radius=f16(fwidth(edge))*0.5h;
  let t=saturate((radius-f16(edge))/(radius+radius));
  let amount=opacity()*(t*t*fma(t,-2.0h,3.0h));
  let mask=f16(textureLoad(previous,vec2i(v.pos.xy),0).r);
  return vec4f(dither(v,ramp(angular(v.uv)))*(mask*amount));
}
"#;
const CUBIC_DEPTH: &str = r#"
fn texel(v:Primitive)->vec4h {
  return dither(v,ramp(f16(v.uv.x)))*opacity();
}
"#;
const CUBIC_MASK: &str = r#"
@fragment fn fs(v:Primitive)->@location(0) vec4f {
  let mask=coverage(v);
  return vec4f(dither(v,ramp(f16(v.uv.x)))*mask);
}
"#;

const CUBIC_MIX: &str = r#"
@group(0) @binding(3) var destination:texture_2d<f32>;
@fragment fn fs(v:Primitive)->@location(0) vec4f {
  let p=vec2i(v.pos.xy);
  let amount=f16(textureLoad(previous,p,0).r)*opacity();
  let color=dither(v,ramp(f16(v.uv.x)));
  if(amount==1.0h){return vec4f(color);}
  return vec4f(mix(vec4h(textureLoad(destination,p,0)),color,amount));
}
"#;
