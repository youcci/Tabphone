// SPDX-License-Identifier: GPL-3.0-or-later
//! Lower verified RenderBox programs. Only active attachments are mapped.
//! The application supplies the transform, segments, depth and color.
use super::*;
#[path = "effects.rs"]
mod effects;
#[path = "primitive.rs"]
mod primitive;
pub const FIRST: usize = 200;
pub const LAST: usize = FIRST + NAMES.len() - 1;

pub(crate) fn split(profile: usize, bytes: &[u8]) -> Result<(&[u8], &[u8])> {
    if !(FIRST..=LAST).contains(&profile) {
        return Ok((bytes, &[]));
    }
    effects::split(profile - FIRST + 160, bytes)
}

pub(crate) fn linked(
    profile: usize,
    extra: &[u8],
    meter: &mut Meter,
) -> Result<Vec<air::LinkedModule>> {
    if !(FIRST..=LAST).contains(&profile) {
        return Ok(Vec::new());
    }
    effects::linked(profile - FIRST + 160, extra, meter)
}
pub const NAMES: &[&str] = &[
    "plane__vertex",
    "plane_color_fragment",
    "path_exterior_vertex",
    "path_exterior_fragment",
    "filter_distance_fragment",
    "accumulator_coverage_fragment_depth",
    "filter_blur_fragment",
    "accumulator_color_fragment",
    "plane_image_stretch_vertex",
    "plane_image_stretch_fragment",
    "filter_color_fragment",
    "primitive_image_vertex",
    "primitive_image_fragment",
    "primitive_image_fragment_depth",
    "primitive__vertex",
    "primitive_color_fragment",
    "primitive_gradient_vertex",
    "primitive_gradient_fragment",
    "custom_effect_vertex",
    "custom_effect_fragment",
    "alpha_effect_vertex",
    "alpha_effect_fragment",
    "primitive_custom_vertex",
    "primitive_custom_fragment_depth",
    "primitive_gradient_fragment_depth",
    "spill_fragment",
    "primitive_coverage_fragment_depth",
    "path_edges_vertex",
    "path_interior_vertex",
    "path_interior_fragment",
    "path_distance_vertex",
    "path_distance_fragment",
    "resolve_color_fragment",
    "plane__vertex",
];

fn state(params: &[u8]) -> Result<[u32; 4]> {
    if params.len() != 40 || params[..8] != [0, 0, 0, 0, 36, 0, 0, 0] {
        return Err("RenderBox uint4 selector");
    }
    Ok(std::array::from_fn(|i| {
        u32::from_le_bytes(params[8 + 4 * i..12 + 4 * i].try_into().unwrap())
    }))
}

pub(super) fn lower(
    e: &air::Entry,
    profile: usize,
    bytes: &[u8],
    params: &[u8],
) -> Result<(String, u32)> {
    use air::abi::Stage;
    let profile = profile.checked_sub(FIRST).ok_or("RenderBox profile")? + 160;
    let (size, tag, count, outputs) = match profile {
        160 => (4080, 5510686481348572569, 2, 1),
        161 => (5792, 18036118934861683455, 1, 2),
        162 => (9584, 8109486673650417301, 4, 5),
        163 => (4160, 2887378226198104956, 5, 1),
        164 => (
            12576,
            11850589115755757337,
            if matches!(state(params)?[0], 393247 | 31 | 65567 | 655391) {
                5
            } else {
                4
            },
            1,
        ),
        166 => (15872, 4983480956069561450, 3, 1),
        165 => (9904, 5111002824228269951, 3, 2),
        167 => (
            20576,
            5672070373662187258,
            if state(params)?[1] == 2818048 { 4 } else { 3 },
            2,
        ),
        168 => (4784, 17574928296630607657, 2, 2),
        169 => (19088, 17984618498835353456, 5, 2),
        170 => (
            22320,
            9462916963457558373,
            if matches!(state(params)?[0], 6291484 | 14876700) {
                4
            } else {
                3
            },
            2,
        ),
        171 => (12464, 11048305993669083044, 2, 3),
        172 => (
            45504,
            17123786777960863547,
            match state(params)? {
                [76546119, 1654784, ..] => 9,
                [68157511, 1654784, ..] => 8,
                [76546119, ..] => 8,
                [68157511 | 1083179143 | 1083179079 | 9437255 | 277872711, ..]
                | [1048647 | 1115207, 147456, ..] => 7,
                _ => 6,
            },
            2,
        ),
        173 => (45664, 6579980209951079962, 6, 3),
        174 => (5120, 7610632004464575760, 2, 2),
        175 => (
            26896,
            1214669081279971472,
            match state(params)?[0] {
                69 => 5,
                18629 => 3,
                _ => 4,
            },
            2,
        ),
        176 => (6352, 3230201358430697170, 2, 3),
        177 => (
            37696,
            16041987372624978222,
            match state(params)?[0] {
                1094 => 5,
                58720326 => 8,
                _ => 7,
            },
            2,
        ),
        178 => (4576, 5612306939761255366, 2, 2),
        179 => (19184, 8815872256136316161, 5, 2),
        180 => (5952, 6752638070404024693, 2, 2),
        181 => (
            35760,
            11970016276027529930,
            if state(params)?[0] == 31982820 { 6 } else { 4 },
            2,
        ),
        182 => (5808, 1418631811167190627, 2, 3),
        183 => (29232, 1646589032726449931, 6, 3),
        184 => (37872, 1900878241528667195, 6, 3),
        185 => (
            18416,
            189221860053215651,
            if state(params)?[1] == 131072 { 3 } else { 4 },
            3,
        ),
        186 => (16384, 4249603603246783801, 3, 2),
        187 => (8576, 2854248566966543222, 4, 1),
        188 => (8624, 13602068930711777098, 4, 1),
        189 => (3216, 15743039315243878517, 1, 1),
        190 => (9488, 12247684755448931180, 4, 4),
        191 => (3728, 15865232778808745167, 4, 1),
        192 => (15920, 1962161411569978486, 4, 0),
        193 => (4080, 5510686481348572569, 2, 1),
        _ => return Err("RenderBox profile"),
    };
    let vertex = matches!(
        profile,
        160 | 162 | 168 | 171 | 174 | 176 | 178 | 180 | 182 | 187 | 188 | 190 | 193
    );
    if !tile::matches_air(bytes, size, tag)
        || e.ep.params.len() != count
        || e.ep.outputs.len() != outputs
        || !(if vertex {
            matches!(e.ep.stage, Stage::Vertex { patch: None })
        } else {
            matches!(e.ep.stage, Stage::Fragment { .. })
        })
    {
        return Err("RenderBox entry");
    }
    if (178..=183).contains(&profile) {
        return effects::lower(e, profile, params);
    }
    if profile == 185 {
        if e.ep.params[1].ty.size != Some(32) {
            return Err("RenderBox spill layout");
        }
        let variant = match state(params)? {
            [35, 2818048, 63603, 45] => ["const offsetRGB=false;", SPILL_ADD],
            [35, 2883584, 63603, 45] => ["const offsetRGB=true;", SPILL_ADD],
            [35, 147456, 63568, 64] => ["", SPILL_MASK],
            [35, 131072, 63603, 12] | [35, 131072, 64030 | 63568, 0] => ["", SPILL_OVER],
            _ => return Err("RenderBox spill selector"),
        };
        return Ok(([SPILL, variant[0], variant[1]].concat(), 0));
    }
    if matches!(profile, 187 | 188) {
        let line = match (profile, state(params)?) {
            (187, [23, 0, 63603, 12]) | (188, [24, 720896, 63603, 12]) => false,
            (187, [87, 0, 63603, 12]) | (188, [88, 720896, 63603, 12]) => true,
            _ => return Err("RenderBox path selector"),
        };
        if e.ep.params[0].ty.size != Some(52) || e.ep.params[1].ty.size != Some(32) {
            return Err("RenderBox path edges");
        }
        return Ok((
            [
                GLOBALS,
                EDGES_START,
                if profile == 187 {
                    EDGES_INDEX
                } else {
                    INTERIOR_INDEX
                },
                EDGES_HEADER,
                if line { LINE_LOOKUP } else { PATH_LOOKUP },
                if line { LINE_ENDPOINT } else { EDGES_END },
                if profile == 187 {
                    "@fragment fn fs(){}"
                } else {
                    ""
                },
            ]
            .concat(),
            0,
        ));
    }
    if profile == 189 {
        if !params.is_empty() {
            return Err("RenderBox interior fragment");
        }
        return Ok((INTERIOR_FRAGMENT.into(), 0));
    }
    if profile == 190 {
        let line = match state(params)? {
            [26, 983040, 63603, 12] | [26, 983040, 64038, 4] | [26, 983040, 63568, 0] => false,
            [90, 983040, 63603, 12] | [90, 983040, 64038, 4] | [90, 983040, 63568, 0] => true,
            _ => return Err("RenderBox path distance selector"),
        };
        if e.ep.params[0].ty.size != Some(52) {
            return Err("RenderBox path distance globals");
        }
        let segments = if line {
            [LINE_LOOKUP, PATH_DISTANCE_LINES]
        } else {
            [PATH_LOOKUP, PATH_DISTANCE_CUBICS]
        };
        return Ok((
            [
                GLOBALS,
                PATH_DISTANCE_VERTEX,
                segments[0],
                segments[1],
                PATH_DISTANCE_PROJECT,
            ]
            .concat(),
            0,
        ));
    }
    if profile == 191 {
        if !params.is_empty() {
            return Err("RenderBox path distance fragment");
        }
        return Ok((PATH_DISTANCE_FRAGMENT.into(), 0));
    }
    if profile == 192 {
        if state(params)? != [16777376, 0, 63568, 32] || e.ep.params[1].ty.size != Some(84) {
            return Err("RenderBox resolve color selector");
        }
        return Ok((RESOLVE_COLOR_PLANAR.into(), 0));
    }
    if profile == 193 {
        if !params.is_empty() || e.ep.params[0].ty.size != Some(28) {
            return Err("RenderBox resolve color vertex");
        }
        return Ok(([GLOBALS, RESOLVE_COLOR_VERTEX].concat(), 0));
    }
    if profile >= 171 {
        return primitive::lower(e, profile, params);
    }
    let body = match profile {
        160 if params.is_empty() && e.ep.params[0].ty.size == Some(28) => PLANE_VERTEX,
        161 if matches!(
            state(params)?,
            [2, 0, 64038, 4] | [2, 0, 63568, 0] | [66, 0 | 131072, 63568, 0] | [2, 0, 63603, 12] | [66, 0 | 131072, 64030, 0] | [66, 0, 64042, 4]
        ) && e.ep.params[0].ty.size == Some(36) =>
        {
            PLANE_FRAGMENT
        }
        162 if matches!(
            state(params)?,
            [25, 720896, 63603, 12]
                | [25, 720896, 64038 | 64042, 4]
                | [25, 720896 | 753664, 63568, 0]
                | [89, 720896 | 753664, 63603, 12]
        ) && e.ep.params[0].ty.size == Some(52) =>
        {
            let segments = if state(params)?[0] == 89 {
                [LINE_LOOKUP, PATH_LINES]
            } else {
                [PATH_LOOKUP, PATH_CUBICS]
            };
            return Ok((
                [
                    GLOBALS,
                    PATH_VERTEX,
                    segments[0],
                    segments[1],
                    PATH_PROJECTION,
                ]
                .concat(),
                0,
            ));
        }
        163 if params.is_empty() => PATH_FRAGMENT,
        164 if e.ep.params[1].ty.size == Some(64) => {
            let code = match state(params)? {
                [131103, 0, 63553, 12] => DISTANCE_SEED,
                [196639, 0, 63553, 12] => DISTANCE_STEP,
                [262175, 0, 63553, 12] => DISTANCE_FINAL,
                [393247, 0, 63553, 44] => DISTANCE_SIGN,
                [31, 0, 64038, 36] => return Ok((DISTANCE_ALPHA.to_string(), 0)),
                [65567, 0, 63603, 44] | [65567, 0, 64038, 36] | [65567, 0, 63568, 32] => {
                    return Ok((DISTANCE_ALPHA_COPY.to_string(), 0));
                }
                [589855, 0, 64038, 4] => DISTANCE_NORMALS,
                [655391, 0, 63603, 44] => DISTANCE_NORMALS_DST,
                _ => return Err("RenderBox distance specialization"),
            };
            return Ok(([DISTANCE, code].concat(), 0));
        }
        165 if matches!(
            state(params)?,
            [1105, 1245184, 63603, 204]
                | [1105, 1245184, 64038, 196]
                | [1105, 1245184, 63568, 192]
                | [81, 1245184, 64038, 196]
        ) && e.ep.params[1].ty.size == Some(40) =>
        {
            let rule = if state(params)?[0] == 81 {
                "const evenOdd=false;"
            } else {
                "const evenOdd=true;"
            };
            return Ok(([rule, ACCUMULATE].concat(), 0));
        }
        166 if matches!(
            state(params)?,
            [33816606, 0, 63553, 12]
                | [63242270 | 63307806, 0, 63568, 0]
                | [63242270, 0, 63513, 12]
        ) && e.ep.params[1].ty.size == Some(160) =>
        {
            let count = match state(params)?[0] {
                33816606 => "const pairs=2u;",
                63307806 => "const pairs=6u;",
                _ => "const pairs=4u;",
            };
            return Ok(([count, BLUR].concat(), 0));
        }
        167 if matches!(
            state(params)?,
            [18, 131072 | 163840, 63568 | 64030, 64] | [18, 131072 | 163840, 63603, 76]
        ) && e.ep.params[1].ty.size == Some(44) =>
        {
            COLOR_RESOLVE_DIRECT
        }
        167 if matches!(
            state(params)?,
            [82, 131072 | 163840, 63603, 76] | [82, 163840, 63568, 64]
        ) && e.ep.params[1].ty.size == Some(44) =>
        {
            COLOR_RESOLVE
        }
        167 if matches!(
            state(params)?,
            [146, 131072 | 163840, 63603, 76] | [146, 131072 | 163840, 63568, 64]
        ) && e.ep.params[1].ty.size == Some(44) =>
        {
            COLOR_RESOLVE_DISTANCE
        }
        167 if state(params)? == [402, 2818048, 63603, 109]
            && e.ep.params[1].ty.size == Some(44) =>
        {
            COLOR_RESOLVE_DISTANCE_ADD
        }
        168 if params.is_empty() && e.ep.params[0].ty.size == Some(60) => STRETCH_VERTEX,
        169 if matches!(
            state(params)?,
            [1048643, 131072 | 163840, 63568, 0] | [1048643, 131072 | 163840, 63603, 12]
        ) && e.ep.params[2].ty.size == Some(60) =>
        {
            return Ok(([primitive::IMAGE_INPUT, STRETCH_FRAGMENT].concat(), 0));
        }
        170 if state(params)? == [28, 0, 63568, 32] && e.ep.params[1].ty.size == Some(72) => {
            MULTIPLY
        }
        170 if state(params)? == [8912924, 0, 63568, 32] && e.ep.params[1].ty.size == Some(72) => {
            MATRIX
        }
        170 if matches!(state(params)?, [14876700, 0 | 32768, 63603, 60])
            && e.ep.params[1].ty.size == Some(72)
            && e.ep.params[2].ty.size == Some(16384) =>
        {
            return Ok(([primitive::TRANSFER, TRANSFER_MATRIX].concat(), 0));
        }
        170 if state(params)? == [6291484, 147456, 63603, 109]
            && e.ep.params[1].ty.size == Some(72) =>
        {
            MASK_MATRIX
        }
        _ => return Err("RenderBox specialization"),
    };
    let mut code = String::new();
    if vertex {
        code.push_str(GLOBALS);
    }
    code.push_str(body);
    Ok((code, 0))
}

const GLOBALS: &str = r#"
@group(0) @binding(0) var<uniform> data:array<vec4u,12>;
fn transformPoint(p:vec2f)->vec2f{
  let u=bitcast<vec4f>(data[0]);
  return fma(p.xx,u.xy,fma(p.yy,u.zw,bitcast<vec2f>(data[1].xy)));
}
"#;

const PLANE_VERTEX: &str = r#"
@vertex fn vs(@builtin(vertex_index) n:u32)->@builtin(position) vec4f{
  let i=n&65535u;
  let p=vec2f(select(1.0,0.0,i==0u || i==3u),select(0.0,1.0,i>1u));
  return vec4f(transformPoint(p),bitcast<f32>(data[1].z)*2.3283064365386963e-10,1.0);
}
"#;

// Portable planar RGB subpixel resolve (resolve_color_fragment [16777376,0,63568,32]):
// maps slot-0 NDC into the 3x-wide r8unorm destination texture without storage_2d<r8unorm>.
const RESOLVE_COLOR_VERTEX: &str = r#"
@vertex fn vs(@builtin(vertex_index) n:u32)->@builtin(position) vec4f{
  let i=n&65535u;
  let p=vec2f(select(1.0,0.0,i==0u || i==3u),select(0.0,1.0,i>1u));
  let q=transformPoint(p);
  let vp=bitcast<vec4f>(data[10]);
  let dstSize=bitcast<vec2f>(data[11].xy);
  let srcPx=vec2f(vp.x+(q.x*0.5+0.5)*vp.z,vp.y+(0.5-q.y*0.5)*vp.w);
  let dstPx=vec2f(srcPx.x*3.0,srcPx.y);
  let ndc=vec2f((dstPx.x/dstSize.x)*2.0-1.0,1.0-(dstPx.y/dstSize.y)*2.0);
  return vec4f(ndc,0.0,1.0);
}
"#;

const RESOLVE_COLOR_PLANAR: &str = r#"
@group(0) @binding(3) var destination:texture_2d<f32>;
@fragment fn fs(@builtin(position) pos:vec4f)->@location(0) vec4f {
  let p=vec2i(pos.xy);
  let c=textureLoad(destination,vec2i(p.x/3,p.y),0);
  let ch=p.x%3;
  let v=select(select(c.b,c.g,ch==1),c.r,ch==0);
  return vec4f(v,0.0,0.0,1.0);
}
"#;

// Metal writes to slots 0 and 2, leaving coverage in slot 1 untouched.
// The temporary layer is consumed once, even for overlapping primitives.
const SPILL: &str = r#"
@group(0) @binding(9) var layer:texture_2d<f32>;
struct Spill { @location(0) color:vec4f, @location(1) clear:vec4f, }
fn spillLayer(p:vec2i)->vec4h {
  return vec4h(textureLoad(layer,p,0))*f16(unpack2x16float(data[3].w).x);
}
"#;

const SPILL_ADD: &str = r#"
@group(0) @binding(3) var destination:texture_2d<f32>;
@fragment fn fs(@builtin(position) pos:vec4f)->Spill {
  let p=vec2i(pos.xy);
  let result=spillLayer(p)+vec4h(textureLoad(destination,p,0));
  let a=saturate(result.a);
  let rgb=select(result.rgb,result.rgb+vec3h(a-result.a),offsetRGB);
  return Spill(vec4f(vec4h(rgb,a)),vec4f(0));
}
"#;

const SPILL_OVER: &str = r#"
@fragment fn fs(@builtin(position) pos:vec4f)->Spill {
  return Spill(vec4f(spillLayer(vec2i(pos.xy))),vec4f(0));
}
"#;

const SPILL_MASK: &str = r#"
@group(0) @binding(8) var mask:texture_2d<f32>;
@fragment fn fs(@builtin(position) pos:vec4f)->Spill {
  let p=vec2i(pos.xy);
  return Spill(vec4f(spillLayer(p)*f16(textureLoad(mask,p,0).r)),vec4f(0));
}
"#;

const PLANE_FRAGMENT: &str = r#"
@fragment fn fs()->@location(0) vec4f{
  return vec4f(unpack2x16float(data[3].z),unpack2x16float(data[3].w));
}
"#;

// The first 32-byte record gives the number of cubic segments and
// their combined edge count. Each later record gives the first edge
// index, reciprocal subdivision count and three control points. P0
// is the preceding record's P3. Match the AIR's binary search, cubic
// evaluation order, signed winding and half-pixel expansion.
const PATH_VERTEX: &str = r#"
@group(0) @binding(1) var<storage,read> points:array<vec2u>;
struct Edge {
  @builtin(position) @invariant pos:vec4f,
  @location(0) @interpolate(linear) span:vec2f,
  @location(1) @interpolate(linear) equation:vec2f,
  @location(2) @interpolate(linear) direction:f32
}
@vertex fn vs(@builtin(vertex_index) vertex:u32,@builtin(instance_index) instance:u32)->Edge{
  let vid=vertex&65535u;
  let n=instance*13u+(vid>>2u);
  let empty=Edge(vec4f(-2.0,-2.0,0.0,1.0),vec2f(0),vec2f(0),0.0);
  let base=data[3].w;
  if(base>=arrayLength(&points)){return empty;}
  let header=points[base];
"#;

const LINE_LOOKUP: &str = r#"
  if(i32(n)>=bitcast<i32>(header.x) || n+2u>=arrayLength(&points)-base){return empty;}
  let first=points[base+n+1u];let last=points[base+n+2u];
  if((first.x&0x7f800000u)==0x7f800000u || (last.x&0x7f800000u)==0x7f800000u){return empty;}
"#;
const LINE_ENDPOINT: &str = r#"
  return project(bitcast<vec2f>(select(first,last,endpoint==1)));
}
"#;
const PATH_LINES: &str = r#"
  let p=transformPoint(bitcast<vec2f>(first));
  let q=transformPoint(bitcast<vec2f>(last));
"#;
const PATH_LOOKUP: &str = r#"
  if(i32(n)>=bitcast<i32>(header.y) || header.x==0u ||
     header.x>=(arrayLength(&points)-base)/4u){return empty;}
  var i=base+4u;
  var remaining=header.x;
  while(remaining>1u){
    let halfCount=remaining>>1u;
    let mid=i+halfCount*4u;
    if(bitcast<i32>(points[mid].x)>i32(n)){remaining=halfCount;}
    else{i=mid;remaining-=halfCount;}
  }
  if((points[i+1u].x & 0x7f800000u)==0x7f800000u){return empty;}
  let p0=bitcast<vec2f>(points[i-1u]);
  let p1=bitcast<vec2f>(points[i+1u]);
  let p2=bitcast<vec2f>(points[i+2u]);
  let p3=bitcast<vec2f>(points[i+3u]);
  let j=i32(n)-bitcast<i32>(points[i].x);
  let dt=bitcast<f32>(points[i].y);
"#;
const PATH_CUBICS: &str = r#"
  let t=vec2f(f32(j)*dt);
  let u=vec2f(f32(j+1)*dt);
  let v=p1-p0; let w=p2-p1;
  let c=v+fma(w,vec2f(-2),p3-p2);
  let b=3.0*(w-v);
  let a=3.0*v;
  let p=transformPoint(fma(fma(fma(c,t,b),t,a),t,p0));
  let q=transformPoint(fma(fma(fma(c,u,b),u,a),u,p0));
"#;
// The vertex-only path emits 32 pairs of endpoints per instance. The
// WebGPU pass retains a primary attachment, with no color outputs. Fixed
// function depth and stencil tests still apply to every rasterized sample.
const EDGES_START: &str = r#"
@group(0) @binding(1) var<storage,read> points:array<vec2u>;
fn project(p:vec2f)->vec4f {
  let scale=bitcast<vec2f>(data[1].zw)*vec2f(1,-1);
  let clip=fma(transformPoint(p),scale,vec2f(-1,1));
  return vec4f(clip,bitcast<f32>(data[2].z)*2.3283064365386963e-10,1.0);
}
@vertex fn vs(@builtin(vertex_index) vertex:u32,@builtin(instance_index) instance:u32)
  -> @builtin(position) @invariant vec4f {
  let vid=vertex&65535u;
"#;
const EDGES_INDEX: &str = r#"
  let n=instance*32u+(vid>>1u);
  let endpoint=i32(vid&1u);
"#;
const INTERIOR_INDEX: &str = r#"
  if((vid&3u)==0u){return project(bitcast<vec2f>(data[2].xy));}
  let n=instance*21u+(vid>>2u);
  let endpoint=select(1,0,(vid&3u)==1u);
"#;
const EDGES_HEADER: &str = r#"
  let empty=vec4f(-2,-2,0,1);
  let base=data[3].w;
  if(base>=arrayLength(&points)){return empty;}
  let header=points[base];
"#;
const EDGES_END: &str = r#"
  let t=f32(j+endpoint)*dt;
  let s=1.0-t;
  let middle=fma(vec2f(s),p1,t*p2);
  let p=fma(vec2f(t*(t*t)),p3,fma(vec2f(s*(s*s)),p0,(3.0*t*s)*middle));
  return project(p);
}
"#;
const INTERIOR_FRAGMENT: &str = r#"
@fragment fn fs(@builtin(front_facing) front:bool)->@location(0) vec2f {
  return vec2f(0,select(-1.0,1.0,front));
}
"#;
const PATH_PROJECTION: &str = r#"
  let d=q-p;
  if(!(abs(d.y)>0.0001)){return empty;}
  let slope=d.x/d.y;
  let line=vec2f(slope,fma(p.y,-slope,p.x));
  let up=d.y>0.0;
  let ys=select(vec2f(q.y,p.y),vec2f(p.y,q.y),up);
  let corner=vid&3u;
  let x=select(bitcast<f32>(data[2].w)+0.5,min(p.x,q.x)-0.5,corner==0u||corner==3u);
  let y=select(ys.y+0.5,ys.x-0.5,corner<2u);
  let scale=bitcast<vec2f>(data[1].zw)*vec2f(1,-1);
  let clip=fma(vec2f(x,y),scale,vec2f(-1,1));
  return Edge(vec4f(clip,bitcast<f32>(data[2].z)*2.3283064365386963e-10,1.0),
    ys,line,select(-1.0,1.0,up));
}
"#;

const PATH_FRAGMENT: &str = r#"
@fragment fn fs(edge:Edge)->@location(0) vec2f{
  let p=trunc(edge.pos.xy);
  let y=vec2f(max(p.y,edge.span.x),min(p.y+1.0,edge.span.y));
  let x=y*edge.equation.x+vec2f(edge.equation.y-p.x);
  let u=saturate(x);
  let h=saturate(y.y-y.x);
  var area=fma(u.y,-h,h);
  if(x.y!=x.x){
    area+=h*((u.y-u.x)*((u.x+u.y)*0.5-x.x))/(x.y-x.x);
  }
  return vec2f(0.0,area*edge.direction);
}
"#;

const PATH_DISTANCE_VERTEX: &str = r#"
@group(0) @binding(1) var<storage,read> points:array<vec2u>;
struct PathDistance {
  @builtin(position) @invariant pos:vec4f,
  @location(0) @interpolate(linear) p:vec2f,
  @location(1) @interpolate(linear) p1p2:vec2f,
  @location(2) @interpolate(linear) denom:f32
}
@vertex fn vs(@builtin(vertex_index) vertex:u32,@builtin(instance_index) instance:u32)->PathDistance{
  let vid=vertex&65535u;
  let n=instance*13u+(vid>>2u);
  let corner=vid&3u;
  let isStart=corner==0u || corner==3u;
  let empty=PathDistance(vec4f(-2.0,-2.0,0.0,1.0),vec2f(0),vec2f(0),0.0);
  let base=data[3].w;
  if(base>=arrayLength(&points)){return empty;}
  let header=points[base];
"#;

const PATH_DISTANCE_CUBICS: &str = r#"
  let t=f32(j)*dt;
  let u=f32(j+1)*dt;
  let v=p1-p0; let w=p2-p1;
  let a=3.0*v;
  let b=3.0*(w-v);
  let c=v+fma(w,vec2f(-2.0),p3-p2);
  let q0=fma(fma(fma(c,vec2f(t),b),vec2f(t),a),vec2f(t),p0);
  let q1=fma(fma(fma(c,vec2f(u),b),vec2f(u),a),vec2f(u),p0);
  let isJoin=select((u<1.0),(t>0.0),isStart);
  var dir=q1-q0;
  if(isJoin){
    let s=select(u,t,isStart);
    dir=fma(fma(3.0*c,vec2f(s),2.0*b),vec2f(s),a);
  }
"#;

const PATH_DISTANCE_LINES: &str = r#"
  let q0=bitcast<vec2f>(first);
  let q1=bitcast<vec2f>(last);
  let isJoin=false;
  let dir=q1-q0;
"#;

const PATH_DISTANCE_PROJECT: &str = r#"
  let r=bitcast<f32>(data[3].x);
  let tr=vec2f(r)*(dir*inverseSqrt(dot(dir,dir)));
  let cap=select(select(tr,-tr,isStart),vec2f(0.0),isJoin);
  let nr=vec2f(-tr.y,tr.x);
  let vp=select(q1,q0,isStart)+cap+select(-nr,nr,corner<2u);
  let invR=1.0/r;
  let outP=(vp-q0)*invR;
  let outP1P2=(q1-q0)*invR;
  let outDenom=1.0/dot(outP1P2,outP1P2);
  let scale=bitcast<vec2f>(data[1].zw)*vec2f(1.0,-1.0);
  let clip=fma(transformPoint(vp),scale,vec2f(-1.0,1.0));
  return PathDistance(vec4f(clip,bitcast<f32>(data[2].z)*2.3283064365386963e-10,1.0),
    outP,outP1P2,outDenom);
}
"#;

const PATH_DISTANCE_FRAGMENT: &str = r#"
@fragment fn fs(v:PathDistance)->@location(0) vec2f{
  let t=saturate(dot(v.p,v.p1p2)*v.denom);
  let diff=fma(v.p1p2,vec2f(-t),v.p);
  let d=saturate(sqrt(dot(diff,diff)));
  return vec2f(0.0,fma(d,-0.5,0.5));
}
"#;

// This fragment reads the previous signed area in attachment 1. Its
// coverage is even-odd folded, modulated by a half, then rounded to a
// half before testing the threshold for advancing depth by one unit.
const ACCUMULATE: &str = r#"
struct Accumulator {
  @location(0) result: vec2f,
  @builtin(frag_depth) depth:f32,
}
@group(0) @binding(8) var winding:texture_2d<f32>;
@fragment fn fs(@builtin(position) pos:vec4f)->Accumulator{
  let value=abs(textureLoad(winding,vec2i(pos.xy),0).g);
  let frac=fract(value);
  let base=value-frac;
  let odd=select(frac,1.0-frac,(u32(base)&1u)!=0u);
  let coverage=select(saturate(value),odd,evenOdd);
  let alpha=quantizeToF16(coverage*unpack2x16float(data[4].y).x);
  let z=bitcast<f32>(data[3].z)+select(0.0,1.0,alpha<0.0010004043579101562);
  return Accumulator(vec2f(alpha,0),z*2.3283064365386963e-10);
}
"#;

// RenderBox uses unnormalized nearest samples for the field, and a
// normalized linear lookup for the initial subpixel displacement. Source
// offsets and active bounds can address a subrectangle of a larger atlas.
const DISTANCE: &str = r#"
@group(0) @binding(1) var field:texture_2d<f32>;
fn pixel(p:vec2f)->vec4h {
  let hi=vec2f(textureDimensions(field))-1.0;
  return vec4h(textureLoad(field,vec2i(clamp(p,vec2f(0),hi)),0));
}
struct Region {
  p:vec2f,
  lo:vec2f,
  hi:vec2f,
  delta:f32
}
fn region(position:vec2f)->Region {
  let a=bitcast<vec4f>(data[3]); let b=bitcast<vec4f>(data[4]);
  let c=bitcast<vec4f>(data[5]);
  return Region(position+vec2f(a.w,b.x),b.yz,vec2f(b.w,c.x),c.w);
}
fn inside(r:Region,d:vec2f)->bool{
  let p=r.p+d;
  return all((d==vec2f(0))|((p>=r.lo)&(p<=r.hi)));
}
"#;

const DISTANCE_SEED: &str = r#"
@group(0) @binding(2) var shape:texture_2d<f32>;
@group(0) @binding(3) var lut:sampler;
fn alpha(r:Region,x:f32,y:f32)->f16 {
  let d=vec2f(x,y)*r.delta;
  return select(0.0h,pixel(r.p+d).a,inside(r,d));
}
@fragment fn fs(@builtin(position) pos:vec4f)->@location(0) vec2f {
  let r=region(pos.xy);
  let a=pixel(r.p).a;
  let tl=alpha(r,-1,-1); let tr=alpha(r,1,-1);
  let bl=alpha(r,-1,1); let br=alpha(r,1,1);
  let gx=(fma(alpha(r,1,0),2.0h,tr)+br)-(fma(alpha(r,-1,0),2.0h,tl)+bl);
  let gy=(fma(alpha(r,0,1),2.0h,bl)+br)-(fma(alpha(r,0,-1),2.0h,tl)+tr);
  let g=vec2h(gx,gy);
  let size=dot(g,g);
  if(size>15.0h || (size>0.5h && a>0.0026035308837890625h && a<0.99755859375h)){
    let n=g*inverseSqrt(size);
    let angle=min(abs(n.x),abs(n.y))/max(abs(n.x),abs(n.y));
    let offset=f16(textureSampleLevel(shape,lut,vec2f(f32(a),f32(angle)),0).r);
    return vec2f(n*offset);
  }
  return vec2f(65504);
}
"#;

// Nearest seed propagation. Strict comparison and visit order choose
// the same displacement when candidates tie. The final selector also
// projects short vectors onto the local edge normal.
const DISTANCE_STEP: &str = concat!("const project=false;\n", include_str!("propagate.wgsl"));
const DISTANCE_FINAL: &str = concat!("const project=true;\n", include_str!("propagate.wgsl"));

const DISTANCE_SIGN: &str = r#"
@group(0) @binding(3) var destination:texture_2d<f32>;
@fragment fn fs(@builtin(position) pos:vec4f)->@location(0) vec2f {
  let r=region(pos.xy);
  let args=bitcast<vec2f>(data[5].yz);
  let d=length(vec2f(vec2h(textureLoad(destination,vec2i(pos.xy),0).xy)));
  let value=saturate(fma(select(d,-d,pixel(r.p).a<0.5h),args.x,args.y));
  return vec2f(vec2h(vec2f(value-args.y,value)));
}
"#;

const DISTANCE_ALPHA: &str = r#"
@group(0) @binding(3) var destination:texture_2d<f32>;
@fragment fn fs(@builtin(position) pos:vec4f)->@location(0) vec4f {
  let d=f16(textureLoad(destination,vec2i(pos.xy),0).a)-0.5h;
  let df=abs(vec2h(f16(dpdx(f32(d))),f16(dpdy(f32(d)))));
  let b=bitcast<vec4f>(data[4]);
  let inside=(pos.xy>b.yz)&(pos.xy<vec2f(b.w,bitcast<f32>(data[5].x)));
  let g=select(vec2h(0.0010004043579101562h),df,inside);
  return vec4f(f32(saturate(fma(d,1.0h/(g.x+g.y),0.5h))));
}
"#;

const DISTANCE_ALPHA_COPY: &str = r#"
@group(0) @binding(3) var destination:texture_2d<f32>;
@fragment fn fs(@builtin(position) pos:vec4f)->@location(0) vec4f {
  let a=f16(textureLoad(destination,vec2i(pos.xy),0).a);
  return vec4f(f32(a));
}
"#;

const DISTANCE_NORMALS: &str = r#"
@fragment fn fs(@builtin(position) pos:vec4f)->@location(0) vec4f {
  let r=region(pos.xy);
  let coverage=pixel(r.p).g;
  if(coverage==0.0h || any(r.p-r.delta<r.lo) || any(r.p+r.delta>r.hi)
     || any(r.p-r.delta>r.hi) || any(r.p+r.delta<r.lo)){return vec4f(0);}
  let dx=vec2f(r.delta,0);let dy=dx.yx;
  var g=vec2f(vec2h(pixel(r.p+dx).r-pixel(r.p-dx).r,pixel(r.p+dy).r-pixel(r.p-dy).r));
  if(any(g!=vec2f(0))){g*=inverseSqrt(dot(g,g));}
  let args=bitcast<vec2f>(data[5].yz);
  return vec4f(f32(coverage),vec2f(vec2h(fma(g,args.xx,args.yy))),1.0);
}
"#;

const DISTANCE_NORMALS_DST: &str = r#"
@group(0) @binding(3) var destination:texture_2d<f32>;
@fragment fn fs(@builtin(position) pos:vec4f)->@location(0) vec4f {
  let r=region(pos.xy);
  let coverage=f16(textureLoad(destination,vec2i(pos.xy),0).r);
  if(coverage==0.0h || any(r.p-r.delta<r.lo) || any(r.p+r.delta>r.hi)
     || any(r.p-r.delta>r.hi) || any(r.p+r.delta<r.lo)){return vec4f(0);}
  let dx=vec2f(r.delta,0);let dy=dx.yx;
  var g=vec2f(vec2h(pixel(r.p+dx).r-pixel(r.p-dx).r,pixel(r.p+dy).r-pixel(r.p-dy).r));
  if(any(g!=vec2f(0))){g*=inverseSqrt(dot(g,g));}
  let args=bitcast<vec2f>(data[5].yz);
  return vec4f(f32(coverage),vec2f(vec2h(fma(g,args.xx,args.yy))),1.0);
}
"#;

const BLUR: &str = r#"
@group(0) @binding(1) var source:texture_2d<f32>;
@group(0) @binding(3) var linearEdge:sampler;
fn lookup(uv:vec2f)->vec4f {
  let coord=uv/vec2f(textureDimensions(source));
  return quantizeToF16(textureSampleLevel(source,linearEdge,coord,0));
}
@fragment fn fs(@builtin(position) pos:vec4f)->@location(0) vec4f {
  let a=bitcast<vec4f>(data[3]);
  let b=bitcast<vec4f>(data[4]);
  let c=bitcast<vec4f>(data[5]);
  let d=bitcast<vec4f>(data[6]);
  let p=fma(pos.xy,vec2f(a.w,b.x),b.yz);
  let lo=vec2f(b.w,c.x);let hi=c.yz;
  let e=bitcast<vec4f>(data[7]);
  let f=bitcast<vec4f>(data[8]);
  let offsets=array<vec2f,6>(vec2f(c.w,d.x),d.yz,vec2f(d.w,e.x),e.yz,vec2f(e.w,f.x),f.yz);
  var result=vec4f(0.0);
  for(var i=0u;i<pairs;i++){
    let w=vec4f(bitcast<f32>(data[(39u+i)/4u][(39u+i)%4u]));
    result=fma(lookup(clamp(p-offsets[i],lo,hi)),w,result);
    result=fma(lookup(clamp(p+offsets[i],lo,hi)),w,result);
  }
  return quantizeToF16(result);
}
"#;

// Consume the signed path mask, blend the covered color, and reset G
// in the same raster operation. The red mask channel is write-protected.
const COLOR_RESOLVE_DIRECT: &str = r#"
struct Resolved {
  @location(0) color:vec4f,
  @location(1) mask:vec2f,
}
@group(0) @binding(8) var winding:texture_2d<f32>;
@fragment fn fs(@builtin(position) pos:vec4f)->Resolved {
  let area=quantizeToF16(textureLoad(winding,vec2i(pos.xy),0).g);
  let rgba=vec4f(unpack2x16float(data[4].y),unpack2x16float(data[4].z));
  let color=quantizeToF16(rgba*area);
  return Resolved(color,vec2f(color.a,0));
}
"#;

const COLOR_RESOLVE: &str = r#"
struct Resolved {
  @location(0) color:vec4f,
  @location(1) mask:vec2f,
}
@group(0) @binding(8) var winding:texture_2d<f32>;
@fragment fn fs(@builtin(position) pos:vec4f)->Resolved {
  let area=quantizeToF16(saturate(abs(textureLoad(winding,vec2i(pos.xy),0).g)));
  let rgba=vec4f(unpack2x16float(data[4].y),unpack2x16float(data[4].z));
  let color=quantizeToF16(rgba*area);
  return Resolved(color,vec2f(color.a,0));
}
"#;

const COLOR_RESOLVE_DISTANCE: &str = r#"
struct Resolved {
  @location(0) color:vec4f,
  @location(1) mask:vec2f,
}
@group(0) @binding(8) var winding:texture_2d<f32>;
@fragment fn fs(@builtin(position) pos:vec4f)->Resolved {
  let v=textureLoad(winding,vec2i(pos.xy),0).g;
  let fl=floor(v);
  let fr=v-fl;
  let odd=(i32(fl)&1)!=0;
  let area=quantizeToF16(select(0.0,fma(-fr,2.0,1.0),odd));
  let rgba=vec4f(unpack2x16float(data[4].y),unpack2x16float(data[4].z));
  let color=quantizeToF16(rgba*area);
  return Resolved(color,vec2f(color.a,0));
}
"#;

const COLOR_RESOLVE_DISTANCE_ADD: &str = r#"
struct Resolved {
  @location(0) color:vec4f,
  @location(1) mask:vec2f,
}
@group(0) @binding(3) var destination:texture_2d<f32>;
@group(0) @binding(8) var winding:texture_2d<f32>;
@fragment fn fs(@builtin(position) pos:vec4f)->Resolved {
  let p=vec2i(pos.xy);
  let v=textureLoad(winding,p,0).g;
  let fl=floor(v);
  let fr=v-fl;
  let odd=(i32(fl)&1)!=0;
  let area=quantizeToF16(select(fr*2.0,1.0,odd));
  let rgba=vec4f(unpack2x16float(data[4].y),unpack2x16float(data[4].z));
  let src=quantizeToF16(rgba*area);
  let dst=quantizeToF16(textureLoad(destination,p,0));
  let sum=quantizeToF16(src+dst);
  return Resolved(vec4f(sum.rgb,saturate(sum.a)),vec2f(src.a,0));
}
"#;

// The image transform acts on the result of the view matrix. The
// texture coordinates are linear across each triangle.
const STRETCH_VERTEX: &str = r#"
struct ImageQuad {
  @builtin(position) pos:vec4f,
  @location(0) @interpolate(linear) uv:vec2f,
}
@vertex fn vs(@builtin(vertex_index) n:u32)->ImageQuad {
  let i=n&65535u;
  let p=transformPoint(vec2f(select(1.0,0.0,i==0u || i==3u),select(0.0,1.0,i>1u)));
  let a=bitcast<vec4f>(data[1]);let b=bitcast<vec4f>(data[2]);let c=bitcast<vec4f>(data[3]);
  let uv=fma(p.xx,vec2f(a.w,b.x),fma(p.yy,b.yz,vec2f(b.w,c.x)));
  return ImageQuad(vec4f(p,a.z*2.3283064365386963e-10,1.0),uv);
}
"#;

const STRETCH_FRAGMENT: &str = r#"
@fragment fn fs(v:ImageQuad)->@location(0) vec4f {
  return quantizeToF16(sourceSample(v.uv,data[3].w));
}
"#;

// The masked transform takes the RGB entries of columns 0, 1, 2 and
// the bias column. The bias is scaled by the destination's alpha.
const MASK_MATRIX: &str = r#"
@group(0) @binding(3) var destination:texture_2d<f32>;
@group(0) @binding(8) var previous:texture_2d<f32>;
fn rgb(x:vec2u)->vec3h {
  return vec3h(vec2h(unpack2x16float(x.x)),f16(unpack2x16float(x.y).x));
}
@fragment fn fs(@builtin(position) pos:vec4f)->@location(0) vec4f {
  let p=vec2i(pos.xy);
  let dst=vec4h(textureLoad(destination,p,0));
  let mask=f16(textureLoad(previous,p,0).r);
  let r=rgb(vec2u(data[3].w,data[4].x));let g=rgb(data[4].yz);
  let b=rgb(vec2u(data[4].w,data[5].x));let bias=rgb(vec2u(data[5].w,data[6].x));
  let c=fma(dst.aaa,bias,fma(dst.bbb,b,fma(dst.rrr,r,g*dst.g)));
  let src=fma(dst,vec4h(1.0h-dst.a),vec4h(c,dst.a));
  if(mask==1.0h){return vec4f(src);}
  return vec4f(mix(dst,src,mask));
}
"#;

// The two 3 by 3 transforms operate on straight RGB. The intermediate
// bias translates the clipping interval and is removed before conversion.
const TRANSFER_MATRIX: &str = r#"
@group(0) @binding(3) var destination:texture_2d<f32>;
fn element(n:u32)->f16 {
  let i=30u+n;
  return f16(unpack2x16float(data[i/8u][(i/2u)%4u])[i%2u]);
}
fn column(n:u32)->vec3h {
  let i=3u*n;
  return vec3h(element(i),element(i+1u),element(i+2u));
}
fn transform(x:vec3h,base:u32)->vec3h {
  return fma(x.bbb,column(base+2u),fma(x.rrr,column(base),x.g*column(base+1u)));
}
@fragment fn fs(@builtin(position) pos:vec4f)->@location(0) vec4f {
  let src=vec4h(textureLoad(destination,vec2i(pos.xy),0));
  let p=select(vec4h(0),vec4h(src.rgb/src.a,src.a),src.a>0.0010004043579101562h);
  let bias=column(3u);
  let clipped=saturate(bias+transform(convertRGB(p.rgb,2048u),0u))-bias;
  let color=convertRGB(transform(clipped,4u),0u);
  return vec4f(vec4h(color*p.a,p.a));
}
"#;

const MULTIPLY: &str = r#"
@group(0) @binding(3) var destination:texture_2d<f32>;
@fragment fn fs(@builtin(position) pos:vec4f)->@location(0) vec4f {
  let color=quantizeToF16(textureLoad(destination,vec2i(pos.xy),0));
  let scale=vec4f(unpack2x16float(data[3].w),unpack2x16float(data[4].x));
  return quantizeToF16(color*scale);
}
"#;

// The 4 by 5 transform operates on straight colors. Below the alpha
// threshold the input to the matrix is zero. Its bias still contributes.
const MATRIX: &str = r#"
@group(0) @binding(3) var destination:texture_2d<f32>;
fn column(words:vec2u)->vec4h {
  return vec4h(vec2h(unpack2x16float(words.x)),vec2h(unpack2x16float(words.y)));
}
@fragment fn fs(@builtin(position) pos:vec4f)->@location(0) vec4f {
  let src=vec4h(textureLoad(destination,vec2i(pos.xy),0));
  var p=vec4h(0);
  if(src.a>0.0010004043579101562h){p=vec4h(src.rgb/src.a,src.a);}
  let r=column(vec2u(data[3].w,data[4].x));
  let g=column(data[4].yz);
  let b=column(vec2u(data[4].w,data[5].x));
  let a=column(data[5].yz);
  let bias=column(vec2u(data[5].w,data[6].x));
  let c=fma(p.aaaa,a,fma(p.bbbb,b,fma(p.rrrr,r,p.gggg*g)))+bias;
  return vec4f(vec4h(c.rgb*c.a,c.a));
}
"#;
