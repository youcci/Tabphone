// SPDX-License-Identifier: GPL-3.0-or-later
//! Link the guest's private IconRendering function to RenderBox's custom_fn.
//! The caller pairs immutable libraries only after validating the wire record.
use super::*;

pub(crate) fn split(profile: usize, bytes: &[u8]) -> Result<(&[u8], &[u8])> {
    if !matches!(profile, 179 | 183) {
        return Ok((bytes, &[]));
    }
    let (header, payload) = bytes.split_at_checked(4).ok_or("linked header")?;
    let n = u32::from_le_bytes(header.try_into().unwrap()) as usize;
    let (base, extra) = payload.split_at_checked(n).ok_or("linked lengths")?;
    if base.is_empty() || extra.is_empty() {
        return Err("empty linked library");
    }
    Ok((base, extra))
}

pub(crate) fn linked(
    profile: usize,
    extra: &[u8],
    meter: &mut Meter,
) -> Result<Vec<air::LinkedModule>> {
    let (name, size, tag) = match profile {
        179 => ("clampToEdges_v1", 4432, 10634874164202529729),
        183 => ("glassHighlight_v1", 5072, 14803973392042724484),
        _ => return Ok(Vec::new()),
    };
    let Library::Metallib(guest) = parse(extra).map_err(|_| "linked container")? else {
        return Err("linked library");
    };
    let mut candidates = guest.functions.iter().filter(|f| f.name == name);
    let f = candidates.next().ok_or("linked symbol")?;
    if candidates.next().is_some() || !tile::matches_air(f.bitcode, size, tag) {
        return Err("linked program");
    }
    let decoded = air::decode(f.bitcode, meter).map_err(|_| "linked AIR")?;
    let symbol = air::LinkedName {
        name: b"custom_fn"[..].into(),
        function: name.as_bytes().into(),
        specialized: false,
        constants: Ok(Default::default()),
        handle: None,
        resolves_references: true,
    };
    Ok(vec![air::LinkedModule {
        functions: vec![symbol],
        code: Ok(air::LinkedCode {
            module: decoded.module,
            abi: decoded.abi,
        }),
    }])
}

pub(super) fn lower(e: &air::Entry, profile: usize, params: &[u8]) -> Result<(String, u32)> {
    let size = |n: usize| e.ep.params[n].ty.size;
    let body = match profile {
        178 | 180
            if params.is_empty() && size(0) == Some(if profile == 178 { 56 } else { 100 }) =>
        {
            [GLOBALS, STRETCH_VERTEX].concat()
        }
        179 if size(2) == Some(56)
            && state(params)? == [1125, 131073, 64038, 4]
            && e.static_samplers.len() == 1 =>
        {
            CLAMP.into()
        }
        181 if size(2) == Some(100) && state(params)? == [228, 0, 63568, 32] => ALPHA.into(),
        181 if size(2) == Some(100)
            && state(params)? == [31982820, 32768, 63603, 44]
            && e.static_samplers.len() == 1 =>
        {
            ALPHA_RAMP.into()
        }
        182 if params.is_empty() && size(0) == Some(112) => {
            ["const useTransform=true;", primitive::VERTEX].concat()
        }
        183 if size(3) == Some(112)
            && state(params)? == [65672, 1245185, 63603, 140]
            && e.static_samplers.len() == 1 =>
        {
            [primitive::EDGE, HIGHLIGHT].concat()
        }
        _ => return Err("RenderBox effect specialization"),
    };
    Ok((body, 0))
}

// The linked function reads a rectangle and five float2s inline after
// CustomEffectGlobals. The descriptor also names an unused device argument.
const CLAMP: &str = r#"
@group(0) @binding(1) var source:texture_2d<f32>;
@group(0) @binding(2) var linearEdge:sampler;
@fragment fn fs(v:ImageQuad)->@location(0) vec4f {
  let origin=bitcast<vec2f>(data[7].zw);
  let a=bitcast<vec4f>(data[8]);let b=bitcast<vec4f>(data[9]);
  let bounds=bitcast<vec4f>(data[10]);
  let p=clamp(v.uv,origin,origin+a.xy);
  let uv=clamp(fma(p.xx,a.zw,fma(p.yy,b.xy,b.zw)),bounds.xy,bounds.zw);
  let alpha=f16(unpack2x16float(data[7].y).x);
  return vec4f(vec4h(textureSample(source,linearEdge,uv))*alpha);
}
"#;

// Map existing layer alpha to a pair of linearly interpolated guest
// stops. The guest binds a separate repeat-filtered dither texture.
const ALPHA_RAMP: &str = r#"
@group(0) @binding(3) var destination:texture_2d<f32>;
@group(0) @binding(4) var repeatLinear:sampler;
@group(0) @binding(5) var<storage,read> stops:array<u32>;
@group(0) @binding(6) var noise:texture_2d<f32>;
fn stopColor(i:u32)->vec4h {
  return vec4h(vec2h(unpack2x16float(stops[i])),vec2h(unpack2x16float(stops[i+1u])));
}
@fragment fn fs(v:ImageQuad)->@location(0) vec4f {
  let a=f16(textureLoad(destination,vec2i(v.pos.xy),0).a);
  let transform=bitcast<vec2f>(data[8].yz);
  let x=saturate(f16(fma(f32(a),transform.x,transform.y)));
  let scaled=x*f16(unpack2x16float(data[9].w).x);
  if(!(scaled>=0.0h && scaled<32768.0h)){return vec4f(0);}
  let i=data[10].z+u32(scaled)*2u;
  if(i+3u>=arrayLength(&stops)){return vec4f(0);}
  let color=mix(stopColor(i),stopColor(i+2u),fract(scaled));
  let n=vec3h(textureSampleLevel(noise,repeatLinear,v.pos.xy/32.0,0).rgb);
  let off=fma(n,vec3h(0.007843017578125h),vec3h(-0.0039215087890625h));
  return vec4f(vec4h(fma(off,color.aaa,color.rgb),color.a));
}
"#;
const ALPHA: &str = r#"
@group(0) @binding(3) var destination:texture_2d<f32>;
@fragment fn fs(v:ImageQuad)->@location(0) vec4f {
  let a=f16(textureLoad(destination,vec2i(v.pos.xy),0).a);
  let transform=bitcast<vec2f>(data[8].yz);
  let x=f16(fma(f32(a),transform.x,transform.y));
  let scale=1.0h/max(f16(fwidth(f32(x))),0.0010004043579101562h);
  let lo=saturate(fma(x,scale,0.5h));
  let hi=saturate(fma(x-1.0h,scale,0.5h));
  let color=vec4h(vec2h(unpack2x16float(data[8].w)),vec2h(unpack2x16float(data[9].x)));
  return vec4f(color*fma(hi,-lo,lo));
}
"#;

// IconRendering samples a signed distance and normal with pixel coordinates
// and a transparent border. The output mask is written to R of slot 1.
const HIGHLIGHT: &str = r#"
@group(0) @binding(1) var field:texture_2d<f32>;
fn readField(coord:vec2i)->vec3f {
  if(any(coord<vec2i(0))||any(coord>=vec2i(textureDimensions(field)))){return vec3f(0);}
  return textureLoad(field,coord,0).rgb;
}
fn sampleField(uv:vec2f)->vec3h {
  let p=uv-0.5;
  let i=vec2i(floor(p));let f=fract(p);
  let top=mix(readField(i),readField(i+vec2i(1,0)),f.x);
  let bottom=mix(readField(i+vec2i(0,1)),readField(i+vec2i(1,1)),f.x);
  return vec3h(mix(top,bottom,f.y));
}
struct HighlightMask {
  @location(0) mask:vec2f,
  @builtin(frag_depth) z:f32,
}
@fragment fn fs(v:Primitive)->HighlightMask {
  let pixel=sampleField(v.uv);
  let params=bitcast<vec4f>(data[23]);
  let height=params.x;
  let light=vec2h(bitcast<vec2f>(data[24].yz));
  let tone=halfColor(vec2u(data[24].w,data[25].x));
  let offset=bitcast<vec2f>(data[25].yz);
  let d=f16((offset.y-f32(pixel.r))*offset.x-params.y);
  let normal=vec2h(1.0h)-pixel.gb*2.0h;
  let t=f16(saturate(f32(d)/height));
  let w=clamp(f16(fwidth(f32(d))),0.0009765625h,2.0h)*0.8330078125h;
  let x=saturate((f16(height)-1.0h)*0.5h);
  let curve=x*x*f16(bitcast<f32>(data[24].x))*(3.0h-2.0h*x);
  let falloff=mix(1.0h,1.0h-t,curve);
  let band=saturate(d/w+0.5h)*f16(saturate((height-f32(d))/f32(w)+0.5));
  let factor=f16(saturate((f32(dot(light,normal))-params.z)/
    f32(max(1.0h-f16(params.z),0.0009765625h)))*f32(falloff));
  let strength=(band*factor)/max(f16((1.0-f32(factor))*params.w+1.0),0.0009765625h);
  let opacityFill=f16(unpack2x16float(data[22].w).x);
  let a=((strength*tone.a)*opacityFill)*edgeAlpha(v);
  let depth=bitcast<f32>(data[20].y)+select(0.0,1.0,a<0.0010004043579101562h);
  return HighlightMask(vec2f(f32(a),0),depth*2.3283064365386963e-10);
}
"#;
