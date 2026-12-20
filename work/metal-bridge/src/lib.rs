// SPDX-License-Identifier: GPL-3.0-or-later
//! Translate selected Metal vertex, fragment and image compute functions to a WebGPU function.
//! Guest identifiers, strings and arbitrary pointer arithmetic never reach WGSL.
mod blur;
mod brim;
mod core_image;
mod generic_compute;
mod generic_render;
mod luma;
mod maps;
mod material;
mod path;
mod renderbox;
mod sdf;
mod siri;
mod tile;
mod vector;
use air::{
    abi::{AbiInt, ParamRole},
    budget::{Budget, Meter},
    container::{Library, parse},
    intrinsics::{
        AirIntrinsic as A, DerivativeOp, Elem, Fragment, LodMode, MathFn as M, Query, TexOp,
    },
    ir::*,
};
use metal2vulkan_air as air;
use std::{fmt::Write, sync::Mutex};
type Result<T> = std::result::Result<T, &'static str>;
const MAX_LIBRARY: usize = 32 << 20;
const MAX_SOURCE: usize = 256 << 10;

const ENTRIES: [&str; 9] = [
    "glass_background_r_lpf",
    "glass_background_minimal_lpf",
    "glass_background_cr_lpf",
    "glass_background_c_lpf",
    "variable_blur_vert_lpf",
    "fixed_vert_lph_spc",
    "fixed_frag_lph_cph",
    "std_vert1_lph",
    "luma_boost_lph",
];
const GLASS_STAGES: [&str; 15] = [
    "variable_blur_vert_lph",
    "glass_background_r_lph",
    "glass_background_minimal_lph",
    "glass_background_cr_lph",
    "glass_background_c_lph",
    "glass_background_e_lph",
    "glass_background_re_lph",
    "glass_background_ce_lph",
    "glass_background_all_lph",
    "glass_background_e_lpf",
    "glass_background_re_lpf",
    "glass_background_ce_lpf",
    "glass_background_all_lpf",
    "glass_foreground_lpf",
    "glass_foreground_lph",
];

// The MPSImage separable filters share a parameter layout. Each horizontal
// and vertical entry still has its own instructions and specializations.
const FILTERS: [&str; 24] = [
    "U2P3F3", "U4P3F3", "U8P3F3", "U16P3F3", "U32P3F3", "U64P3F3", "U128P3F3", "U256P3F3", "D2F6",
    "D2F10", "D4F6", "D4F10", "D8F10", "D8F14", "D8F18", "D8F22", "D8F26", "D8F30", "F3", "F5",
    "F7", "F9", "F11", "F13",
];
const FIRST_KERNEL: usize = 13;
fn filter_profile(name: &[u8]) -> Option<usize> {
    let (direction, base) = name.split_last()?;
    let vertical = match direction {
        b'H' => 0,
        b'V' => 1,
        _ => return None,
    };
    FILTERS
        .iter()
        .position(|f| f.as_bytes() == base)
        .map(|i| FIRST_KERNEL + 2 * i + vertical)
}
fn filter_name(profile: usize) -> Option<String> {
    let index = profile.checked_sub(FIRST_KERNEL)?;
    let dir = if index % 2 == 0 { "H" } else { "V" };
    Some(format!("{}{dir}", FILTERS.get(index / 2)?))
}

pub fn translate(bytes: &[u8], profile: usize) -> Result<String> {
    specialized(bytes, profile, &[], &mut [0; 9]).map(|(code, _)| code)
}

// RGFX v3 FunctionConstant records have 32 bytes of storage, but AIR
// expects exactly the packed value. Retain the guest indices and types.
fn constants(data: &[u8]) -> Result<std::collections::BTreeMap<u32, air::ConstValue>> {
    if !data.len().is_multiple_of(40) || data.len() > 128 * 40 {
        return Err("constant table");
    }
    let mut out = std::collections::BTreeMap::new();
    for row in data.as_chunks::<40>().0 {
        let index = u32::from_le_bytes(row[..4].try_into().unwrap());
        let raw = u32::from_le_bytes(row[4..8].try_into().unwrap());
        let ty = air::metal::DataType::try_from(raw).map_err(|_| "constant type")?;
        let (base, size) = [
            (3, 4),
            (16, 2),
            (29, 4),
            (33, 4),
            (37, 2),
            (41, 2),
            (45, 1),
            (49, 1),
            (53, 1),
            (81, 8),
            (85, 8),
        ]
        .into_iter()
        .find(|&(base, _)| raw >= base && raw < base + 4)
        .ok_or("constant type")?;
        let n = (raw - base + 1) * size;
        let bytes = row[8..8 + n as usize].into();
        if out.insert(index, air::ConstValue { ty, bytes }).is_some() {
            return Err("duplicate constant");
        }
    }
    Ok(out)
}

fn specialized(
    bytes: &[u8],
    profile: usize,
    params: &[u8],
    map_slots: &mut vector::Slots,
) -> Result<(String, u32)> {
    // Profiles 0..4 use reconstructed backdrops, 4..9 bind the guest's
    // glass inputs, 9 and 10 specialize the fixed-function color pair,
    // 11 and 12 translate framebuffer luminance. Profiles 13..64 target
    // MPSImage filters, 64..74 cover SiriUICore, 74..80 cover VectorKit,
    // 80..96 handle backdrop resampling, masks and blur passes.
    // 96..111 select half-precision and extended glass passes.
    // 111..114 cover edge seeds, coordinate propagation and outlines.
    // 114..118 translate the Home indicator and variable blur passes.
    // 118..138 evaluate the signed distance field in the shader.
    // 138..141 lower imageblock passes, 141..143 clear path rectangles,
    // 143..145 sum luminance, 145..148 transform Core Image tiles.
    let kernel = (FIRST_KERNEL..64).contains(&profile);
    let blur = matches!(profile, 80..=95 | blur::SINGLE);
    let map = (74..80).contains(&profile) || vector::is(profile);
    let siri = (64..74).contains(&profile);
    let direct = profile >= 4;
    let fixed = matches!(profile, 9 | 10);
    let luma = matches!(profile, 11 | 12);
    let filter;
    let name = match profile {
        renderbox::FIRST..=renderbox::LAST => renderbox::NAMES[profile - renderbox::FIRST],
        p if vector::is(p) => vector::NAMES[p - vector::FIRST],
        0..=4 => ENTRIES[profile],
        5..=8 => ENTRIES[profile - 5],
        9 | 10 if !params.is_empty() => ENTRIES[profile - 4],
        143 if params.is_empty() => "compute_average_luma",
        144 if params.is_empty() => "compute_sum_luma",
        145..=147 | 150..=154 if params.is_empty() => {
            core_image::name(profile).ok_or("profile")?
        }
        141..=142 if params.is_empty() => path::NAMES[profile - 141],
        138..=140 if params.is_empty() => tile::NAMES[profile - 138],
        118..=137 if params.is_empty() => sdf::NAMES[profile - 118],
        148 if params.is_empty() => material::NAMES[4],
        114..=117 if params.is_empty() => material::NAMES[profile - 114],
        111..=113 if params.is_empty() => brim::NAMES[profile - 111],
        96..=110 if params.is_empty() => GLASS_STAGES[profile - 96],
        blur::SINGLE if params.is_empty() => "single_pass_blur_3_lph",
        80..=95 if params.is_empty() => blur::NAMES[profile - 80],
        74..=79 => maps::NAMES[profile - 74],
        64..=73 => siri::NAMES[profile - 64],
        FIRST_KERNEL.. => {
            filter = filter_name(profile).ok_or("profile")?;
            &filter
        }
        11 | 12 if params.is_empty() => ENTRIES[profile - 4],
        _ => return Err("profile"),
    };
    let mut constants = constants(params)?;
    // Choose VectorKit's own non-framebuffer-fetch path on multisample
    // targets. WebGPU handles the patterned stroke's blend in fixed state.
    if profile == vector::PATTERN_FRAGMENT
        && let Some(flag) = constants.get_mut(&0)
    {
        if flag.bytes.len() != 1 {
            return Err("ribbon flag");
        }
        flag.bytes[0] = 0;
    }
    if bytes.len() > MAX_LIBRARY {
        return Err("library size");
    }
    let (bytes, external) = renderbox::split(profile, bytes)?;
    let Library::Metallib(lib) = parse(bytes).map_err(|_| "container")? else {
        return Err("not metallib");
    };
    let f = lib
        .functions
        .iter()
        .find(|f| f.name == name)
        .ok_or("entry")?;
    // wasm32-unknown-unknown has no wall clock. The browser owns the worker
    // deadline. Keep the decoder's allocation and instruction budgets in force.
    let mut meter = Meter::new(&Budget::with_deadline(None));
    let code = air::decode(f.bitcode, &mut meter).map_err(|_| "AIR")?;
    let linked = renderbox::linked(profile, external, &mut meter)?;
    let e = air::specialize_linked(
        code,
        &air::SpecRequest {
            entry: f.name.to_string(),
            constants,
            ..Default::default()
        },
        &linked,
        &mut meter,
    )
    .map_err(|_| "specialize")?;
    let vertex = matches!(profile, 4 | 9 | 11 | 80 | 92 | 96 | 118 | 128)
        || (siri || map) && profile.is_multiple_of(2);
    if (renderbox::FIRST..=renderbox::LAST).contains(&profile) {
        return renderbox::lower(&e, profile, f.bitcode, params);
    }
    if matches!(profile, 145..=147 | 150..=154) {
        return core_image::lower(&e, profile, f.bitcode);
    }
    if matches!(profile, 143 | 144) {
        return luma::lower(&e, profile, f.bitcode);
    }
    if matches!(profile, 141 | 142) {
        return path::lower(&e, profile, f.bitcode);
    }
    if (138..=140).contains(&profile) {
        return tile::lower(&e, profile, f.bitcode);
    }
    let textured = fixed
        && e.ep
            .params
            .iter()
            .any(|p| p.param == 6 || (profile == 10 && p.param == 1));
    if (118..=137).contains(&profile) {
        sdf::check(&e, profile)?;
    } else if matches!(profile, 114..=117 | 148) {
        material::check(&e, profile)?;
    } else if (111..=113).contains(&profile) {
        brim::check(&e, profile)?;
    } else if blur {
        blur::check(&e, profile)?;
    } else if vector::is(profile) {
        vector::check(&e, vertex)?;
    } else if map {
        maps::check(&e, profile)?;
    } else if siri {
        siri::check(&e, profile)?;
    } else if kernel {
        check_image(&e)?;
    } else if luma {
        check_luma(&e, vertex)?;
    } else if fixed {
        check_fixed(&e, vertex, textured)?;
    } else if vertex {
        check_vertex(&e, false)?;
    } else {
        check_abi(
            &e,
            matches!(profile, 97..=104 | 110),
            matches!(profile, 109 | 110),
        )?;
    }
    let layout = TypeLayouts::new(&e.layout, e.module.types(), &mut meter).map_err(|_| "layout")?;
    let b = e
        .module
        .func(e.func)
        .and_then(|f| f.body.as_ref())
        .ok_or("body")?;
    let max_insts = if (118..=137).contains(&profile) {
        3584
    } else if (101..=108).contains(&profile) {
        1536
    } else {
        1024
    };
    if b.insts.len() > max_insts || b.blocks.len() > if kernel || fixed { 256 } else { 128 } {
        return Err("complexity");
    }
    Shader {
        e: &e,
        profile,
        siri,
        map,
        indexed: Default::default(),
        vertex,
        direct,
        fixed,
        textured,
        luma,
        kernel,
        layout,
        addresses: vec![None; b.insts.len()],
    }
    .emit(b, map_slots)
}

// Only kernels indexed by the global pixel coordinate can be dispatched
// with a different WebGPU workgroup shape.
fn check_image(e: &air::Entry) -> Result<()> {
    use air::abi::{Builtin, Stage};
    let types = [
        "texture2d<float, write>",
        "texture2d<float, sample>",
        "sampler",
        "Params_t",
        "ushort2",
    ];
    if !matches!(e.ep.stage, Stage::Kernel { .. })
        || e.ep.params.len() != 5
        || !e.ep.outputs.is_empty()
    {
        return Err("image kernel");
    }
    for (i, p) in e.ep.params.iter().enumerate() {
        let ok = match (i, &p.role) {
            (0 | 1, ParamRole::Texture(t)) => t.location.index == AbiInt::Const(i as u32),
            (2, ParamRole::Sampler { location }) => location.index == AbiInt::Const(0),
            (3, ParamRole::Buffer(b)) => {
                b.location.index == AbiInt::Const(0) && p.ty.size == Some(128)
            }
            (4, ParamRole::Builtin(Builtin::ThreadPositionInGrid)) => true,
            _ => false,
        };
        if !ok
            || p.param != i as u32
            || p.ty.name.as_ref().is_none_or(|t| t.to_string() != types[i])
        {
            return Err("image kernel slot");
        }
    }
    Ok(())
}

fn check_luma(e: &air::Entry, vertex: bool) -> Result<()> {
    use ParamRole::*;
    use air::abi::{OutputRole, Stage};
    if vertex {
        if !matches!(e.ep.stage, Stage::Vertex { patch: None })
            || e.ep.params.len() != 5
            || e.ep.outputs.len() != 3
        {
            return Err("luma vertex");
        }
    } else if !matches!(e.ep.stage, Stage::Fragment { .. })
        || e.ep.params.len() != 6
        || e.ep.outputs.len() != 1
        || !matches!(
            e.ep.outputs[0].role,
            OutputRole::RenderTarget {
                attachment: AbiInt::Const(0),
                index: 0,
                ..
            }
        )
    {
        return Err("luma fragment");
    }
    for (i, p) in e.ep.params.iter().enumerate() {
        let ok = match (vertex, i, &p.role) {
            (true, 0..=2, VertexInput { location }) => {
                location.index == AbiInt::Const([0, 1, 3][i])
            }
            (true, 3 | 4, Buffer(b)) => b.location.index == AbiInt::Const(i as u32 - 1),
            (false, 0, Builtin(_)) | (false, 1 | 2, FragmentInput(_)) => true,
            (false, 3, Texture(t)) => t.location.index == AbiInt::Const(3),
            (false, 4, Buffer(b)) => {
                b.location.index == AbiInt::Const(1) && b.buffer_size == Some(6)
            }
            (
                false,
                5,
                ColorInput {
                    index: AbiInt::Const(0),
                    raster_order_group: None,
                },
            ) => true,
            _ => false,
        };
        if !ok || p.param != i as u32 {
            return Err("luma slot");
        }
    }
    Ok(())
}

fn perspective(e: &air::Entry, vertex: bool) -> bool {
    if vertex {
        e.ep.outputs.iter().any(|o| o.field == 6)
    } else {
        e.ep.params.iter().any(|p| p.param == 5)
    }
}
fn check_fixed(e: &air::Entry, vertex: bool, textured: bool) -> Result<()> {
    use ParamRole::*;
    use air::abi::{Interpolation, OutputRole, Sampling, Stage};
    let outputs = &e.ep.outputs;
    let per = perspective(e, vertex);
    let (uv, uv1, color_name) = if per {
        ("texcoord0A_per", "texcoord1A_per", "color_per")
    } else {
        ("texcoord0A_lin", "texcoord1A_lin", "color_lin")
    };
    if vertex {
        let compact = !textured && e.ep.params.len() == 3;
        let dual = textured
            && outputs.get(2).is_some_and(|o| {
                o.field == if per { 3 } else { 9 }
                    && o.name.as_ref().is_some_and(|n| n.to_string() == uv1)
            });
        let point = compact
            && outputs
                .get(1)
                .is_some_and(|o| o.field == 7 && matches!(o.role, OutputRole::PointSize));
        let color_slot = if point {
            2
        } else if dual {
            3
        } else if textured {
            2
        } else {
            1
        };
        if textured
            && outputs.get(1).is_none_or(|o| {
                o.field != if per { 2 } else { 8 }
                    || o.name.as_ref().is_none_or(|n| n.to_string() != uv)
            })
        {
            return Err("fixed vertex coordinate");
        }
        if !matches!(e.ep.stage, Stage::Vertex { patch: None })
            || outputs.len() != color_slot + 1
            || outputs[0].field != 0
            || !matches!(outputs[0].role, OutputRole::Position { .. })
            || outputs[color_slot].field != if per { 6 } else { 12 }
            || outputs[color_slot]
                .name
                .as_ref()
                .is_none_or(|n| n.to_string() != color_name)
            || !compact && e.ep.params.len() != 5 + usize::from(textured)
        {
            return Err("fixed vertex outputs");
        }
        for (i, p) in e.ep.params.iter().enumerate() {
            let i = if compact { [0, 3, 4][i] } else { i };
            let role = match (&p.role, i) {
                (VertexInput { location }, 0..=3) => location.index == AbiInt::Const(i as u32),
                (Buffer(b), 5) => b.location.index == AbiInt::Const(3),
                (Buffer(b), 4) => b.location.index == AbiInt::Const(2) && b.buffer_size == Some(64),
                _ => false,
            };
            if !role
                || p.param != [0, 2, 3, 4, 5, 6][i]
                || p.ty.name.as_ref().is_none_or(|n| {
                    n.to_string()
                        != ["float4", "float2", "float2", "half4", "float4x4", "float4"][i]
                })
            {
                return Err("fixed vertex binding");
            }
        }
    } else {
        if !matches!(e.ep.stage, Stage::Fragment { .. })
            || outputs.len() != 1
            || outputs[0].field > 1
            || !matches!(outputs[0].role,OutputRole::RenderTarget{attachment:AbiInt::Const(i),index:0,raster_order_group:None} if i==outputs[0].field)
        {
            return Err("fixed attachments");
        }
        let mut color = false;
        let mut sampled = 0;
        for p in &e.ep.params {
            match (&p.role, p.param) {
                (FragmentInput(v), i)
                    if i == if per { 5 } else { 10 }
                        && matches!(
                            v.interpolation,
                            Interpolation::Smooth {
                                sampling: Sampling::Center,
                                perspective: p
                            } if p==per
                        )
                        && p.name.as_ref().is_some_and(|n| n.to_string() == color_name) =>
                {
                    color = true
                }
                (FragmentInput(v), i)
                    if i == if per { 2 } else { 7 }
                        && textured
                        && matches!(
                            v.interpolation,
                            Interpolation::Smooth {
                                sampling: Sampling::Center,
                                perspective: p
                            } if p==per
                        )
                        && p.name.as_ref().is_some_and(|n| n.to_string() == uv1) => {}
                (FragmentInput(v), i)
                    if i == if per { 1 } else { 6 }
                        && matches!(
                            v.interpolation,
                            Interpolation::Smooth {
                                sampling: Sampling::Center,
                                perspective: p
                            } if p==per
                        )
                        && p.name.as_ref().is_some_and(|n| n.to_string() == uv) =>
                {
                    sampled |= 1
                }
                (Buffer(b), 18)
                    if b.location.index == AbiInt::Const(7) && b.buffer_size == Some(131072) => {}
                (Buffer(b), 30) if b.location.index == AbiInt::Const(4) && p.ty.size == Some(8) => {
                }
                (Buffer(b), 15) if b.location.index == AbiInt::Const(2) => sampled |= 2,
                (Buffer(b), 16)
                    if b.location.index == AbiInt::Const(5) && b.buffer_size == Some(2) => {}
                (
                    ColorInput {
                        index: AbiInt::Const(1),
                        raster_order_group: None,
                    },
                    37,
                ) => {}
                (Texture(t), 24) if t.location.index == AbiInt::Const(4) => {}
                (Sampler { location }, 40) if location.index == AbiInt::Const(1) => {}
                (Texture(t), 29) if t.location.index == AbiInt::Const(9) => {}
                (
                    ColorInput {
                        index: AbiInt::Const(0),
                        raster_order_group: None,
                    },
                    36,
                ) => {}
                (Texture(t), 23) if t.location.index == AbiInt::Const(3) => sampled |= 4,
                (Sampler { location }, 39) if location.index == AbiInt::Const(0) => sampled |= 8,
                (Builtin(_), 0 | 11) | (Builtin(air::abi::Builtin::PointCoord), 12) => {}
                (Buffer(b), 14)
                    if b.location.index == AbiInt::Const(1) && b.buffer_size == Some(272) => {}
                _ => return Err("fixed fragment binding"),
            }
        }
        // QuartzCore specializes the UV, LOD bias and sampled image independently.
        // Presence in the ABI does not imply a load in the specialized body.
        // Require a matched texture/sampler and validate every use below.
        if !color || (sampled & 1 != 0) != textured || !matches!(sampled & 12, 0 | 12) {
            return Err("fixed varying");
        }
    }
    Ok(())
}

fn check_vertex(e: &air::Entry, analytic: bool) -> Result<()> {
    use ParamRole::*;
    if !matches!(e.ep.stage, air::abi::Stage::Vertex { patch: None })
        || e.ep.params.len() != 5
        || e.ep.outputs.len() != 3
    {
        return Err("vertex input");
    }
    for (i, p) in e.ep.params.iter().enumerate() {
        let ty = ["float4", "float2", "float2", "float4x4", "float4"][i];
        let ok = match (&p.role, i) {
            (VertexInput { location }, 0..=2) => location.index == AbiInt::Const(i as u32),
            (Buffer(b), 3 | 4) => b.location.index == AbiInt::Const((i - 1) as u32),
            _ => false,
        };
        if !ok || p.param != i as u32 || p.ty.name.as_ref().is_none_or(|n| n.to_string() != ty) {
            return Err("vertex binding");
        }
    }
    for (i, o) in e.ep.outputs.iter().enumerate() {
        if o.name.as_ref().is_none_or(|n| {
            n.to_string()
                != if analytic {
                    ["position", "sdf_uv", "src_uv"][i]
                } else {
                    ["position", "texcoord0", "texcoord1"][i]
                }
        }) {
            return Err("varying");
        }
    }
    Ok(())
}
fn check_abi(e: &air::Entry, half: bool, foreground: bool) -> Result<()> {
    use ParamRole::*;
    if !matches!(e.ep.stage, air::abi::Stage::Fragment { .. }) {
        return Err("stage");
    }
    if e.ep.params.len() != if foreground { 7 } else { 8 } {
        return Err("parameter count");
    }
    for (i, p) in e.ep.params.iter().enumerate() {
        let names = [
            "position",
            "texcoord0",
            "texcoord1",
            "source_texture",
            "sdf_texture",
            "u",
            "u_ext",
            "edr_scale",
        ];
        let types = [
            "float4",
            "float2",
            "float2",
            if half {
                "texture2d<half, sample>"
            } else {
                "texture2d<float, sample>"
            },
            if half {
                "texture2d<half, sample>"
            } else {
                "texture2d<float, sample>"
            },
            if foreground {
                "GlassForegroundUniforms"
            } else {
                "GlassBackgroundUniforms"
            },
            "GlassBackgroundUniformsExt",
            if half { "half" } else { "float" },
        ];
        let slot = if foreground && i == 6 { 7 } else { i };
        if p.name.as_ref().is_none_or(|n| n.to_string() != names[slot])
            || p.ty
                .name
                .as_ref()
                .is_none_or(|t| t.to_string() != types[slot])
        {
            return Err("argument type");
        }
        let ok = match (&p.role, i) {
            (Builtin(_), 0) | (FragmentInput(_), 1 | 2) => true,
            (Texture(t), 3 | 4) => t.location.index == AbiInt::Const(i as u32),
            (Buffer(b), 5) if foreground => {
                b.location.index == AbiInt::Const(1) && p.ty.size == Some(80)
            }
            (Buffer(b), 5..=7) => {
                b.location.index == AbiInt::Const([1, 9, 6][slot - 5])
                    && p.ty.size == Some((if half { [240, 28, 2] } else { [320, 28, 4] })[slot - 5])
            }
            _ => false,
        };
        if !ok || p.param != i as u32 {
            return Err("binding layout");
        }
    }
    Ok(())
}

#[derive(Clone, Copy)]
struct Address {
    base: usize,
    end: usize,
}
struct Shader<'a> {
    profile: usize,
    siri: bool,
    map: bool,
    indexed: std::collections::BTreeMap<usize, siri::Index>,
    vertex: bool,
    direct: bool,
    fixed: bool,
    textured: bool,
    luma: bool,
    kernel: bool,
    e: &'a air::Entry,
    layout: TypeLayouts,
    addresses: Vec<Option<Address>>,
}
impl Shader<'_> {
    fn ty(&self, t: TypeId) -> Result<&Type> {
        self.e.module.types().get(t).ok_or("type")
    }
    fn shape(&self, t: TypeId) -> Result<(&Type, u32)> {
        match self.ty(t)? {
            Type::Vector {
                elem,
                len: len @ 2..=4,
            } => Ok((self.ty(*elem)?, *len)),
            s => Ok((s, 1)),
        }
    }
    fn name(&self, t: TypeId) -> Result<String> {
        let (s, n) = self.shape(t)?;
        let kind = match s {
            Type::Int(1) => "bool",
            Type::Int(8 | 16 | 32) => "u32",
            Type::Int(64) if self.siri || self.fixed || vector::is(self.profile) => "u32",
            Type::Half | Type::Float => "f32",
            _ => return Err("type kind"),
        };
        Ok(if n == 1 {
            kind.to_string()
        } else {
            format!("vec{n}<{kind}>")
        })
    }
    fn literal(&self, id: ConstId, depth: u8) -> Result<String> {
        if depth > 1 {
            return Err("nested constant");
        }
        let c = self.e.module.consts().get(id).ok_or("constant")?;
        let ty = self.name(c.ty)?;
        Ok(match &c.value {
            Const::Float(bits) if ty == "f32" => match self.ty(c.ty)? {
                // WGSL rejects a constant expression that evaluates to infinity.
                // The jump pass tests this exact half bit pattern as a sentinel.
                Type::Half if (self.profile == 112 || self.fixed) && *bits == 0x7c00 => {
                    "unpack2x16float(infinityBits).x".to_string()
                }
                Type::Half => format!("unpack2x16float({bits}u).x"),
                _ => format!("bitcast<f32>({bits}u)"),
            },
            Const::Int(x) if ty == "bool" => (*x != 0).to_string(),
            Const::Int(x) => format!("{x}u"),
            Const::Null | Const::Undef | Const::Poison => format!("{ty}()"),
            Const::Aggregate(ids) if ids.len() <= 4 => format!(
                "{ty}({})",
                ids.iter()
                    .map(|id| self.literal(*id, depth + 1))
                    .collect::<Result<Vec<_>>>()?
                    .join(",")
            ),
            _ => return Err("constant kind"),
        })
    }
    fn small_int_exp(&self, v: Value) -> Option<u32> {
        let Value::Const(id) = v else {
            return None;
        };
        let scalar = |cid: ConstId| -> Option<u32> {
            let c = self.e.module.consts().get(cid)?;
            let Const::Float(bits) = c.value else {
                return None;
            };
            match self.ty(c.ty).ok()? {
                Type::Float => {
                    let f = f32::from_bits(bits as u32);
                    let n = f as u32;
                    if (2..=6).contains(&n) && f == n as f32 {
                        Some(n)
                    } else {
                        None
                    }
                }
                Type::Half => match bits {
                    0x4000 => Some(2),
                    0x4200 => Some(3),
                    0x4400 => Some(4),
                    0x4500 => Some(5),
                    0x4600 => Some(6),
                    _ => None,
                },
                _ => None,
            }
        };
        if let Some(n) = scalar(id) {
            return Some(n);
        }
        let c = self.e.module.consts().get(id)?;
        let Const::Aggregate(ids) = &c.value else {
            return None;
        };
        let first = scalar(*ids.first()?)?;
        if ids.iter().all(|&cid| scalar(cid) == Some(first)) {
            Some(first)
        } else {
            None
        }
    }
    fn index(&self, v: Value) -> Result<usize> {
        if let Value::Const(id) = v {
            match self.e.module.consts().get(id).map(|c| &c.value) {
                Some(Const::Int(i)) => return usize::try_from(*i).map_err(|_| "large index"),
                Some(Const::Null) => return Ok(0),
                _ => {}
            }
        }
        Err("dynamic index")
    }
    fn val(&self, v: Value) -> Result<String> {
        match v {
            Value::Arg(a)
                if self.fixed
                    && !self.vertex
                    && matches!(a.index(), 1 | 2 | 5)
                    && perspective(self.e, false) =>
            {
                Ok(format!("a{}", a.index() + 5))
            }
            Value::Arg(a) if vector::is(self.profile) && a.index() < 32 => {
                Ok(format!("a{}", a.index()))
            }
            Value::Arg(a) if self.siri && a.index() < 13 => Ok(format!("a{}", a.index())),
            Value::Arg(a)
                if self.fixed
                    && ((self.vertex && matches!(a.index(), 0 | 2 | 3 | 4))
                        || (!self.vertex
                            && (matches!(a.index(), 0 | 10 | 11 | 36 | 37)
                                || (self.textured && matches!(a.index(), 6 | 7))))) =>
            {
                Ok(format!("a{}", a.index()))
            }
            Value::Arg(_) if self.fixed => Err("fixed argument"),
            Value::Arg(a) if self.kernel && a.index() == 4 => Ok("a4".into()),
            Value::Arg(_) if self.kernel => Err("kernel argument"),
            Value::Arg(a) if self.luma && !self.vertex && a.index() == 5 => Ok("a5".into()),
            Value::Arg(a) if self.profile == 93 && a.index() == 3 => Ok("a3".into()),
            Value::Arg(a) if a.index() < 3 => Ok(format!("a{}", a.index())),
            Value::Const(id) => self.literal(id, 0),
            Value::Inst(i) => Ok(format!("v{}", i.index())),
            _ => Err("argument"),
        }
    }
    // Follow constant struct and array indices using the guest AIR layout.
    // image_arg is float4[6] while blend_arg is half4[6]. Both may be
    // addressed by indexing a pointer returned by an earlier GEP.
    fn fixed_gep(&self, mut ty: TypeId, base: Value, indices: &[Value]) -> Result<Address> {
        let mut a = self.addr(base)?;
        if a.base == 0
            && indices.len() == 1
            && self.index(indices[0])? == 1
            && matches!(self.ty(ty)?, Type::Float)
        {
            return Ok(Address { base: 4, end: 8 });
        }
        if a.base < 16 || indices.is_empty() || indices.len() > 8 {
            return Err("fixed uniform pointer");
        }
        for (i, &v) in indices.iter().enumerate() {
            let index = self.index(v)?;
            let offset = if i == 0 {
                self.layout
                    .alloc_size(ty)
                    .and_then(|n| n.checked_mul(index as u64))
                    .ok_or("uniform stride")?
            } else {
                match self.ty(ty)? {
                    Type::Struct { fields, .. } => {
                        let off = *self
                            .layout
                            .field_offsets(ty)
                            .and_then(|s| s.get(index))
                            .ok_or("uniform field")?;
                        ty = *fields.get(index).ok_or("field type")?;
                        off
                    }
                    Type::Array { elem, len } if (index as u64) < *len => {
                        ty = *elem;
                        self.layout
                            .alloc_size(ty)
                            .and_then(|n| n.checked_mul(index as u64))
                            .ok_or("array stride")?
                    }
                    Type::Vector { elem, len } if index < *len as usize => {
                        ty = *elem;
                        self.layout
                            .store_size(ty)
                            .and_then(|n| n.checked_mul(index as u64))
                            .ok_or("vector stride")?
                    }
                    _ => return Err("fixed uniform index"),
                }
            };
            if offset >= (a.end - a.base) as u64 {
                return Err("uniform offset");
            }
            a.base += offset as usize;
        }
        Ok(a)
    }
    fn addr(&self, v: Value) -> Result<Address> {
        match v {
            Value::Arg(a) if matches!(self.profile, 94 | 95) => match a.index() {
                3 => Ok(Address {
                    base: 0,
                    end: if self.profile == 94 { 24 } else { 16 },
                }),
                4 => Ok(Address { base: 96, end: 98 }),
                _ => Err("alpha address"),
            },
            Value::Arg(a) if !self.vertex && (118..=137).contains(&self.profile) => {
                sdf::base(self.profile, a.index())
            }
            Value::Arg(a) if matches!(self.profile, 114..=117 | 148) => {
                material::base(self.profile, a.index())
            }
            Value::Arg(a) if (111..=113).contains(&self.profile) => {
                brim::base(self.profile, a.index())
            }
            Value::Arg(a) if vector::is(self.profile) => self.vector_base(a.index()),
            Value::Arg(a) if self.map => maps::base(self.profile, a.index()),
            Value::Arg(a) if self.siri => siri::base(self.profile, a.index()),
            Value::Arg(a) if self.kernel && a.index() == 3 => Ok(Address { base: 0, end: 128 }),
            Value::Arg(a) if self.fixed && self.vertex && a.index() == 5 => Ok(Address {
                base: 368,
                end: 432,
            }),
            Value::Arg(a) if self.textured && self.vertex && a.index() == 6 => Ok(Address {
                base: 432,
                end: 464,
            }),
            Value::Arg(a) if self.fixed && !self.vertex && a.index() == 16 => {
                Ok(Address { base: 8, end: 10 })
            }
            Value::Arg(a) if self.fixed && !self.vertex && a.index() == 15 => {
                Ok(Address { base: 0, end: 4 })
            }
            Value::Arg(a) if self.fixed && !self.vertex && a.index() == 14 => {
                Ok(Address { base: 16, end: 288 })
            }
            Value::Arg(a) if self.fixed && !self.vertex && a.index() == 30 => Ok(Address {
                base: 464,
                // Up to 32 packed half4s for consecutive transforms.
                // The load footprint, rounded to whole half4s, controls
                // the actual copy from the guest binding.
                end: 464 + 32 * 8,
            }),
            Value::Arg(_) if self.fixed => Err("fixed address"),
            Value::Arg(a) if self.profile == 92 && a.index() == 5 => Ok(Address {
                base: 448,
                end: 456,
            }),
            Value::Arg(a) if self.profile == 93 && a.index() == 6 => {
                Ok(Address { base: 96, end: 98 })
            }
            Value::Arg(a) if matches!(self.profile, 81..=91 | blur::SINGLE) && a.index() == 5 => {
                Ok(Address { base: 96, end: 98 })
            }
            Value::Arg(a) if self.luma && !self.vertex && a.index() == 4 => {
                Ok(Address { base: 0, end: 6 })
            }
            Value::Arg(a) if self.vertex && a.index() == 3 => Ok(Address {
                base: 368,
                end: 432,
            }),
            Value::Arg(a) if self.vertex && a.index() == 4 => Ok(Address {
                base: 432,
                end: 464,
            }),
            Value::Arg(a) if matches!(self.profile, 109 | 110) => match a.index() {
                5 => Ok(Address { base: 0, end: 80 }),
                6 => Ok(Address {
                    base: 352,
                    end: if self.profile == 110 { 354 } else { 356 },
                }),
                _ => Err("foreground address"),
            },
            Value::Arg(a) if !self.vertex && (5..=7).contains(&a.index()) => {
                let ranges = if (97..=104).contains(&self.profile) {
                    [(0, 240), (320, 348), (352, 354)]
                } else {
                    [(0, 320), (320, 348), (352, 356)]
                };
                let (base, end) = ranges[a.index() - 5];
                Ok(Address { base, end })
            }
            Value::Inst(id) => self.addresses[id.index()].ok_or("unresolved pointer"),
            _ => Err("address"),
        }
    }
    fn load(&self, t: TypeId, v: Value) -> Result<String> {
        let Address { base, end } = self.addr(v)?;
        let (s, n) = self.shape(t)?;
        let size = match s {
            Type::Int(8) => 1,
            Type::Half | Type::Int(16) => 2,
            Type::Float | Type::Int(32) => 4,
            _ => return Err("buffer type"),
        };
        if base % size != 0 || base + size * n as usize > end {
            return Err("buffer bounds");
        }
        let mut parts = vec![];
        for i in 0..n as usize {
            let p = base + size * i;
            let w = if let Value::Inst(id) = v
                && let Some(index) = self.indexed.get(&id.index())
            {
                index.word(p)
            } else {
                format!("metalData[{}][{}]", p / 16, p % 16 / 4)
            };
            parts.push(match s {
                Type::Half => format!("unpack2x16float({w})[{}]", p % 4 / 2),
                Type::Int(16) => format!("(({w} >> {}u) & 65535u)", (p % 4) * 8),
                Type::Int(8) => format!("(({w} >> {}u) & 255u)", (p % 4) * 8),
                Type::Float => format!("bitcast<f32>({w})"),
                _ => w,
            });
        }
        Ok(if n == 1 {
            parts.remove(0)
        } else {
            format!("{}({})", self.name(t)?, parts.join(","))
        })
    }
    // Derivatives must be taken before coverage/ink rejection. Verify
    // that the operand is exactly channel zero of the unshifted SDF.
    fn sdf_distance(&self, v: Value) -> Option<()> {
        let b = self.e.module.func(self.e.func)?.body.as_ref()?;
        let instr = |value| match value {
            Value::Inst(i) => b.insts.get(i).map(|ins| &ins.kind),
            _ => None,
        };
        let v = match instr(v)? {
            InstKind::Cast {
                op: CastOp::FPExt,
                v,
            } => *v,
            _ => v,
        };
        let InstKind::ExtractElement { vec, idx } = instr(v)? else {
            return None;
        };
        if self.index(*idx).ok()? != 0 {
            return None;
        }
        let InstKind::ExtractValue { agg, indices } = instr(*vec)? else {
            return None;
        };
        if **indices != [0] {
            return None;
        }
        let InstKind::Call(call) = instr(*agg)? else {
            return None;
        };
        let [Value::Arg(texture), _, Value::Arg(uv), ..] = &*call.args else {
            return None;
        };
        (texture.index() == 4 && uv.index() == 2).then_some(())
    }
    // Extended background and foreground programs have two small sampling loops.
    // Accept only counter=phi(0,counter+1) with a constant exit test.
    // No guest-supplied value can control the WGSL iteration limit.
    fn glass_loops(&self, b: &Body) -> Result<Vec<(BlockId, BlockId, usize)>> {
        use InstKind as I;
        // Brim searches a 3x3 neighborhood with nested counters -1,0,1.
        let jump = self.profile == 112;
        let mut loops: Vec<(BlockId, BlockId, usize)> = vec![];
        let inst = |id| b.insts.get(id).map(|i| &i.kind);
        for (from, block) in b.blocks.iter() {
            let Some(I::CondBr {
                c: Value::Inst(c),
                t,
                f,
                hints: Some(_),
            }) = block.inst_ids().next_back().and_then(inst)
            else {
                continue;
            };
            let Some(I::ICmp {
                pred: IntPredicate::Eq,
                a: Value::Inst(next),
                b: limit,
            }) = inst(*c)
            else {
                return Err("loop comparison");
            };
            let Some(I::BinOp {
                op: BinOp::Add,
                a: Value::Inst(counter),
                b: step,
                ..
            }) = inst(*next)
            else {
                return Err("loop step");
            };
            let Some(I::Phi { incoming, .. }) = inst(*counter) else {
                return Err("loop counter");
            };
            let header = b.blocks.get(*f).ok_or("loop header")?;
            // Color transfer may branch once per channel. A conditional
            // has one or two forward arms, each going straight to the
            // latch. Keep the existing self-loop and glass cases intact.
            let span = from
                .index()
                .checked_sub(f.index())
                .ok_or("loop direction")?;
            if self.fixed && span != 0 {
                let terminator = |id: usize| {
                    b.blocks
                        .get(BlockId::new(id as u32))?
                        .inst_ids()
                        .next_back()
                        .and_then(inst)
                };
                let Some(I::CondBr {
                    t: left,
                    f: right,
                    hints: None,
                    ..
                }) = terminator(f.index())
                else {
                    return Err("color loop branch");
                };
                let destinations = [
                    left.index().min(right.index()),
                    left.index().max(right.index()),
                ];
                if !matches!(span, 2 | 3)
                    || destinations != [f.index() + 1, f.index() + 2]
                    || !(f.index() + 1..from.index())
                        .all(|i| matches!(terminator(i), Some(I::Br { dest, .. }) if *dest == from))
                    || t.index() != from.index() + 1
                {
                    return Err("color loop arms");
                }
            }
            // QuartzCore iterates over RGB or RGBA. Validate the stack
            // counter's stores before using the vector width as a hard cap.
            let n = if self.fixed
                && let Value::Inst(l) = limit
                && let Some(I::Load {
                    ptr: Value::Inst(p),
                    ..
                }) = inst(*l)
                && matches!(inst(*p), Some(I::Alloca { .. }))
            {
                for (_, s) in b.insts.iter() {
                    if let I::Store {
                        ptr: Value::Inst(q),
                        val,
                        ..
                    } = s.kind
                        && q == *p
                        && !matches!(self.index(val)?, 3 | 4)
                    {
                        return Err("gamma channel count");
                    }
                }
                4
            } else {
                self.index(*limit)?
            };
            let initial = if jump { u32::MAX as usize } else { 0 };
            if jump && n != 2 {
                return Err("jump bound");
            }
            if (!self.fixed && !matches!(span, 0 | 2))
                || *t == *f
                || !header.inst_ids().any(|i| i == *counter)
                || self.index(*step)? != 1
                || (!jump && !matches!(n, 3 | 4))
                || incoming.len() != 2
                || !incoming.contains(&(Value::Inst(*next), from))
                || !incoming
                    .iter()
                    .any(|(v, src)| src.index() < f.index() && self.index(*v) == Ok(initial))
                || loops.len() >= 2
                || loops.iter().any(|&(prev, _, _)| prev.index() >= f.index())
            {
                return Err("loop bounds");
            }
            loops.push((from, *f, if jump { 3 } else { n }));
        }
        Ok(loops)
    }

    fn fixed_arg(&self, value: Value) -> Option<usize> {
        let Value::Inst(id) = value else {
            return None;
        };
        let inst = self
            .e
            .module
            .func(self.e.func)?
            .body
            .as_ref()?
            .insts
            .get(id)?;
        let InstKind::Phi { incoming, .. } = &inst.kind else {
            return None;
        };
        if let [(Value::Arg(a), _)] = &**incoming {
            Some(a.index())
        } else {
            None
        }
    }
    fn call(&self, c: &Call) -> Result<String> {
        let Callee::Air { op, .. } = &c.callee else {
            return Err("indirect call");
        };
        let fun = match op {
            A::Pack(p)
                if self.profile == vector::SHADOW
                    && p.dir == air::intrinsics::PackDir::Pack
                    && p.format == air::intrinsics::PackFormat::Unorm4x8
                    && c.args.len() == 1 =>
            {
                return Ok(format!("pack4x8unorm({})", self.val(c.args[0])?));
            }
            A::Math(m)
                if self.profile == vector::SHADOW
                    && m.f == M::IClamp(air::intrinsics::Sign::Signed)
                    && c.args.len() == 3
                    && self.index(c.args[1])? == 0
                    && self.index(c.args[2])? == 3 =>
            {
                return Ok(format!(
                    "u32(clamp(bitcast<i32>({}),0,3))",
                    self.val(c.args[0])?
                ));
            }
            A::Derivative(d) if vector::is(self.profile) && !self.vertex && c.args.len() == 1 => {
                let f = match d.op {
                    DerivativeOp::Dfdx => "dpdx",
                    DerivativeOp::Dfdy => "dpdy",
                    DerivativeOp::Fwidth => "fwidth",
                };
                return Ok(format!("{f}({})", self.val(c.args[0])?));
            }
            A::Convert(d)
                if self.fixed && c.args.len() == 1 && !d.saturate && d.dst.lanes == d.src.lanes =>
            {
                use air::intrinsics::NumKind;
                let v = self.val(c.args[0])?;
                return Ok(
                    match (d.src.elem, d.dst.elem, d.dst.lanes, d.src_kind, d.dst_kind) {
                        (Elem::F32, Elem::I32, 2, _, NumKind::Unsigned) => format!("vec2u({v})"),
                        (Elem::I32, Elem::F32, 2, NumKind::Unsigned, _) => format!("vec2f({v})"),
                        (Elem::I8 | Elem::I32, Elem::F32 | Elem::F16, 1, NumKind::Unsigned, _) => {
                            format!("f32({v})")
                        }
                        (Elem::F16, Elem::F32, _, _, _) | (Elem::F32, Elem::F16, _, _, _) => v,
                        (Elem::I1, Elem::F16, 1, NumKind::Unsigned, _) => {
                            format!("select(0.0,1.0,{v})")
                        }
                        (Elem::F16 | Elem::F32, Elem::I1, 1, _, _) => {
                            format!("(u32({v}) & 1u)!=0u")
                        }
                        (Elem::I32, Elem::F16 | Elem::F32, 1, NumKind::Signed, _) => {
                            format!("f32(bitcast<i32>({v}))")
                        }
                        _ => return Err("fixed conversion"),
                    },
                );
            }
            A::Math(m)
                if self.profile >= 118
                    && matches!(m.f, M::Abs(air::intrinsics::Sign::Signed))
                    && c.args.len() == 1 =>
            {
                return Ok(format!("u32(abs(bitcast<i32>({})))", self.val(c.args[0])?));
            }
            A::Convert(d)
                if self.profile >= 118
                    && d.src.elem == Elem::F32
                    && d.dst.elem == Elem::I32
                    && d.dst_kind == air::intrinsics::NumKind::Signed
                    && d.src.lanes == 1
                    && d.dst.lanes == 1
                    && !d.saturate
                    && c.args.len() == 1 =>
            {
                return Ok(format!("bitcast<u32>(i32({}))", self.val(c.args[0])?));
            }
            A::Texture(t) if matches!(self.profile, 114..=117 | 148) => {
                return self.material_sample(c, t.op);
            }
            A::Math(m)
                if self.profile == 117
                    && matches!(m.f, M::IMin(air::intrinsics::Sign::Unsigned)) =>
            {
                "min"
            }
            A::Convert(d)
                if matches!(self.profile, 114 | 117)
                    && !d.saturate
                    && c.args.len() == 1
                    && d.src.lanes == d.dst.lanes =>
            {
                let v = self.val(c.args[0])?;
                return Ok(match (d.src.elem, d.dst.elem, d.dst.lanes) {
                    (Elem::I1, Elem::F16, 3) => format!("select(vec3f(0),vec3f(1),{v})"),
                    (Elem::F32, Elem::I32, 1)
                        if d.dst_kind == air::intrinsics::NumKind::Unsigned =>
                    {
                        format!("u32({v})")
                    }
                    (Elem::I32, Elem::F32, 1)
                        if d.src_kind == air::intrinsics::NumKind::Unsigned =>
                    {
                        format!("f32({v})")
                    }
                    (Elem::F32, Elem::I1, 1) => format!("(u32({v})&1u)!=0u"),
                    (Elem::F16, Elem::F32, 2) | (Elem::F32, Elem::F16, 2) => v,
                    _ => return Err("material conversion"),
                });
            }
            A::Texture(t)
                if (111..=113).contains(&self.profile) && !matches!(t.op, TexOp::Query(_)) =>
            {
                return self.brim_sample(c, t.op);
            }
            A::Convert(d)
                if (111..=113).contains(&self.profile) && c.args.len() == 1 && !d.saturate =>
            {
                let v = self.val(c.args[0])?;
                return Ok(match (d.dst.elem, d.dst.lanes, d.src.elem, d.src.lanes) {
                    (Elem::I32, 2, Elem::F32, 2) => format!("vec2u({v})"),
                    (Elem::I32, 1, Elem::F16, 1) => format!("u32({v})"),
                    (Elem::F32, 2, Elem::I32, 2) => format!("vec2f({v})"),
                    (Elem::F32, 1, Elem::I32, 1) => format!("f32({v})"),
                    (Elem::I1, 1, Elem::F32, 1) => format!("(u32({v})&1u)!=0u"),
                    _ => return Err("brim convert"),
                });
            }
            A::Texture(t) if matches!(self.profile, 81..=91 | 93..=95 | blur::SINGLE) => {
                let [Value::Arg(tex), sampler, uv, _, offset, mode, lod, _, _] = &*c.args else {
                    return Err("blur sample");
                };
                let slot = if self.profile == 93 { 4 } else { 2 };
                let threshold = matches!(self.profile, 94 | 95);
                match sampler {
                    Value::Const(id) if threshold => self.alpha_sampler(*id)?,
                    Value::Arg(s) if !threshold && s.index() == slot + 1 => (),
                    _ => return Err("blur sampler"),
                }
                if tex.index() != slot || self.index(*offset)? != 0 {
                    return Err("blur resource");
                }
                let name = match t.op {
                    TexOp::Sample {
                        compare: false,
                        lod: LodMode::Level,
                        offset: true,
                    } if !threshold && self.index(*mode)? == 1 => "metalLevel",
                    TexOp::Sample {
                        compare: false,
                        lod: LodMode::Bias,
                        offset: true,
                    } if self.index(*mode)? == 0 => "metalBias",
                    _ => return Err("blur sampling mode"),
                };
                return Ok(format!(
                    "quantizeToF16({name}(sourceTexture,imageSampler,{},{}))",
                    self.val(*uv)?,
                    self.val(*lod)?
                ));
            }
            // AIR uses signless integer vectors. Convert through i32 and
            // keep their two's-complement representation for the phase mask.
            A::Convert(d)
                if self.kernel
                    && c.args.len() == 1
                    && !d.saturate
                    && d.src.elem == Elem::F32
                    && d.src.lanes == 2
                    && d.dst.lanes == 2
                    && d.dst.elem == Elem::I32
                    && d.dst_kind == air::intrinsics::NumKind::Signed
                    && d.rounding.is_none() =>
            {
                return Ok(format!("bitcast<vec2u>(vec2i({}))", self.val(c.args[0])?));
            }
            A::Texture(t)
                if self.profile == 79 && matches!(t.op, TexOp::Sample { compare: false, .. }) =>
            {
                let [
                    Value::Arg(tex),
                    Value::Arg(sam),
                    uv,
                    _,
                    offset,
                    mode,
                    _,
                    _,
                    _,
                ] = &*c.args
                else {
                    return Err("copy sample");
                };
                if tex.index() != 2
                    || sam.index() != 3
                    || self.index(*offset)? != 0
                    || self.index(*mode)? != 0
                {
                    return Err("copy args");
                }
                return Ok(format!(
                    "quantizeToF16(metalGrad(sourceTexture,imageSampler,sourceMode,{},mapDx,mapDy))",
                    self.val(*uv)?
                ));
            }
            A::Convert(d)
                if (self.map
                    || self.profile == 93
                    || matches!(self.profile, 97..=104 | 110 | 119..=127))
                    && d.dst.elem == Elem::F16
                    && d.src.elem == Elem::F32
                    && d.dst.lanes == d.src.lanes
                    && c.args.len() == 1
                    && !d.saturate =>
            {
                return self.val(c.args[0]);
            }
            A::Texture(t) if self.siri && matches!(t.op, TexOp::Sample { compare: false, .. }) => {
                return self.siri_sample(c);
            }
            A::Texture(t) if self.kernel => match t.op {
                TexOp::Write => {
                    let [Value::Arg(dst), xy, color, level, _] = &*c.args else {
                        return Err("image write");
                    };
                    if dst.index() != 0 || self.index(*level)? != 0 {
                        return Err("image output");
                    }
                    return Ok(format!(
                        "textureStore(destination,{}, {})",
                        self.val(*xy)?,
                        self.val(*color)?
                    ));
                }
                TexOp::Sample {
                    compare: false,
                    offset: true,
                    lod: LodMode::Bias,
                } => {
                    let [Value::Arg(tex), Value::Arg(sam), uv, _, offset, _, _, _, _] = &*c.args
                    else {
                        return Err("image sample");
                    };
                    if tex.index() != 1 || sam.index() != 2 || self.index(*offset)? != 0 {
                        return Err("image source");
                    }
                    return Ok(format!("sampleSource({})", self.val(*uv)?));
                }
                _ => return Err("image texture op"),
            },
            A::Convert(d)
                if self.kernel
                    && d.src.elem == Elem::I16
                    && d.src_kind == air::intrinsics::NumKind::Unsigned
                    && c.args.len() == 1
                    && !d.saturate =>
            {
                let v = self.val(c.args[0])?;
                return match (d.dst.elem, d.dst.lanes, d.src.lanes) {
                    (Elem::I32, 2, 2) => Ok(v),
                    (Elem::F32, 1, 1) => Ok(format!("f32({v})")),
                    _ => Err("image conversion"),
                };
            }
            A::Texture(t)
                if self.luma
                    && matches!(
                        t.op,
                        TexOp::Sample {
                            compare: false,
                            offset: true,
                            lod: LodMode::Bias
                        }
                    ) =>
            {
                let [Value::Arg(tex), Value::Const(_), uv, _, offset, _, _, _, _] = &*c.args else {
                    return Err("luma sample");
                };
                if tex.index() != 3 || self.index(*offset)? != 0 {
                    return Err("luma lookup");
                }
                // The LUT binding is restricted to a single mip level.
                return Ok(format!(
                    "quantizeToF16(textureSampleLevel(lumaTable,linearFilter,{},0.0))",
                    self.val(*uv)?
                ));
            }
            A::BoolReduce(r) if c.args.len() == 1 => {
                if r.all {
                    "all"
                } else {
                    "any"
                }
            }
            A::Texture(t)
                if self.fixed
                    && !self.vertex
                    && matches!(
                        t.op,
                        TexOp::Sample {
                            compare: false,
                            lod: LodMode::Bias,
                            offset: true
                        }
                    ) =>
            {
                let [tex, sampler, uv, _, offset, mode, bias, _, _] = &*c.args else {
                    return Err("fixed sample");
                };
                if let Value::Const(cid) = sampler {
                    use air::abi::{AddressMode, Coordinates, Filter, MipFilter};
                    let Some(Const::GlobalAddr(global)) =
                        self.e.module.consts().get(*cid).map(|c| &c.value)
                    else {
                        return Err("fixed sampler global");
                    };
                    let (_, s) = self
                        .e
                        .static_samplers
                        .iter()
                        .find(|(g, _)| g == global)
                        .ok_or("fixed sampler index")?;
                    if s.address_s != s.address_t
                        || s.coordinates != Coordinates::Normalized
                        || s.min_filter != s.mag_filter
                        || s.mip_filter != MipFilter::None
                        || self.index(*offset)? != 0
                        || self.index(*mode)? != 0
                    {
                        return Err("fixed sampler state");
                    }
                    let pair = match (self.fixed_arg(*tex), s.address_s, s.min_filter) {
                        (Some(29), AddressMode::Repeat, Filter::Nearest) => {
                            "noiseTexture,noiseSampler"
                        }
                        (Some(24), AddressMode::ClampToEdge, Filter::Linear) => {
                            "auxTexture,auxSampler"
                        }
                        _ => return Err("fixed sampler pair"),
                    };
                    return Ok(format!(
                        "quantizeToF16(textureSampleLevel({pair},{},0.0))",
                        self.val(*uv)?
                    ));
                }
                let Value::Arg(sampler) = sampler else {
                    return Err("fixed sampler");
                };
                let pair = match (self.fixed_arg(*tex), sampler.index()) {
                    (Some(23), 39) => "sourceTexture,imageSampler,sourceMode",
                    (Some(24), 40) => "auxTexture,auxSampler,auxMode",
                    _ => return Err("fixed sampler input"),
                };
                if !self.textured || self.index(*offset)? != 0 || self.index(*mode)? != 0 {
                    return Err("texture source");
                }
                let uv = self.val(*uv)?;
                let bias = self.val(*bias)?;
                return Ok(format!(
                    "quantizeToF16(metalGrad({pair},{uv},dpdx({uv})*exp2({bias}),dpdy({uv})*exp2({bias})))"
                ));
            }
            A::Math(m) => match m.f {
                M::Pow | M::Powr => {
                    if c.args.len() == 2
                        && matches!(c.args[0], Value::Inst(_) | Value::Arg(_))
                        && let Some(n) = self.small_int_exp(c.args[1])
                    {
                        let x = self.val(c.args[0])?;
                        return Ok(match n {
                            2 => format!("({x}*{x})"),
                            3 => format!("({x}*{x}*{x})"),
                            4 => format!("(({x}*{x})*({x}*{x}))"),
                            5 => format!("(({x}*{x})*({x}*{x})*{x})"),
                            6 => format!("(({x}*{x}*{x})*({x}*{x}*{x}))"),
                            _ => unreachable!(),
                        });
                    }
                    "pow"
                }
                M::Rsqrt => "inverseSqrt",
                M::Cos => "cos",
                M::Sin => "sin",
                M::Tan => "tan",
                M::Asin => "asin",
                M::Acos => "acos",
                M::Atan => "atan",
                M::Sinh => "sinh",
                M::Cosh => "cosh",
                M::Tanh => "tanh",
                M::Exp => "exp",
                M::Exp2 => "exp2",
                M::Log => "log",
                M::Ceil => "ceil",
                M::Trunc => "trunc",
                M::Rint => "round",
                M::Atan2 if self.fixed && c.args.len() == 2 => "atan2",
                M::FMin3 | M::FMedian3
                    if self.profile == vector::HILLSHADE && c.args.len() == 3 =>
                {
                    let a = self.val(c.args[0])?;
                    let b = self.val(c.args[1])?;
                    let c = self.val(c.args[2])?;
                    return Ok(if m.f == M::FMedian3 {
                        format!("max(min({a},{b}),min(max({a},{b}),{c}))")
                    } else {
                        format!("min(min({a},{b}),{c})")
                    });
                }
                M::FMax3
                    if (self.fixed || self.profile == vector::HILLSHADE) && c.args.len() == 3 =>
                {
                    return Ok(format!(
                        "max(max({},{}),{})",
                        self.val(c.args[0])?,
                        self.val(c.args[1])?,
                        self.val(c.args[2])?
                    ));
                }
                M::FMax => "max",
                M::FMin => "min",
                M::Dot => "dot",
                M::Floor => "floor",
                M::Fract => "fract",
                M::Saturate => "saturate",
                M::Fma => "fma",
                M::Sqrt => "sqrt",
                M::Log2 => "log2",
                M::FSign => "sign",
                M::Fabs => "abs",
                M::Mix => "mix",
                M::Clamp => "clamp",
                _ => return Err("math"),
            },
            A::Derivative(d) if d.op == DerivativeOp::Fwidth && c.args.len() == 1 => {
                if self.profile == 77 && matches!(c.args[0],Value::Arg(a) if a.index()==1) {
                    return Ok("gridWidth".into());
                }
                if self.siri || self.fixed && !self.vertex {
                    return Ok(format!("fwidth({})", self.val(c.args[0])?));
                }
                self.sdf_distance(c.args[0]).ok_or("derivative source")?;
                return Ok("footprint".to_string());
            }
            A::Convert(d) if d.dst.elem == Elem::F32 && d.src.elem == Elem::F16 => "",
            A::Convert(d)
                if d.dst.lanes == 1 && d.src.lanes == 1 && c.args.len() == 1 && !d.saturate =>
            {
                use air::intrinsics::NumKind;
                let v = self.val(c.args[0])?;
                return Ok(match (d.dst.elem, d.src.elem, d.src_kind) {
                    (Elem::F16 | Elem::F32, Elem::I1, NumKind::Unsigned) => {
                        format!("select(0.0,1.0,{v})")
                    }
                    (Elem::I32, Elem::F32, NumKind::Float)
                        if vector::is(self.profile) && d.dst_kind == NumKind::Signed =>
                    {
                        format!("bitcast<u32>(i32({v}))")
                    }
                    (Elem::F32 | Elem::F16, Elem::I32, NumKind::Unsigned) => format!("f32({v})"),
                    (Elem::F32 | Elem::F16, Elem::I32, NumKind::Signed) => {
                        format!("f32(bitcast<i32>({v}))")
                    }
                    (Elem::I1, Elem::F32 | Elem::F16, NumKind::Float) => {
                        format!("(u32({v}) & 1u) != 0u")
                    }
                    _ => return Err("conversion"),
                });
            }
            A::Texture(t) if matches!(t.op, TexOp::Query(Query::Width | Query::Height)) => {
                let [Value::Arg(tex), level] = &*c.args else {
                    return Err("dimensions ABI");
                };
                if tex.index() != 3 || self.index(*level)? != 0 {
                    return Err("dimensions index");
                }
                // The reconstructed source uses normalized full-panel coordinates.
                let width = matches!(t.op, TexOp::Query(Query::Width));
                return Ok(if self.direct {
                    if width {
                        "textureDimensions(sourceTexture).x"
                    } else {
                        "textureDimensions(sourceTexture).y"
                    }
                } else if width {
                    "u32(g.screen.x)"
                } else {
                    "u32(g.screen.y)"
                }
                .to_string());
            }
            A::Texture(t)
                if matches!(
                    t.op,
                    TexOp::Sample {
                        compare: false,
                        offset: true,
                        ..
                    }
                ) =>
            {
                let [
                    Value::Arg(tex),
                    Value::Const(_),
                    uv,
                    _,
                    offset,
                    mode,
                    lod,
                    _,
                    _,
                ] = &*c.args
                else {
                    return Err("sample ABI");
                };
                if self.index(*offset)? != 0 {
                    return Err("texture offset");
                }
                let coord = self.val(*uv)?;
                // Foreground uses an implicit bias sample. The direct device
                // accepts only single-level foreground sources.
                if matches!(self.profile, 109 | 110 | 127 | 137)
                    && tex.index() == 3
                    && self.index(*mode)? == 0
                    && matches!(
                        t.op,
                        TexOp::Sample {
                            lod: LodMode::Bias,
                            ..
                        }
                    )
                {
                    return Ok(format!("airSource({coord},0.0)"));
                }
                if !matches!(
                    (tex.index(), t.op),
                    (
                        3,
                        TexOp::Sample {
                            lod: LodMode::Level,
                            ..
                        }
                    ) | (
                        4,
                        TexOp::Sample {
                            lod: LodMode::Bias,
                            ..
                        }
                    )
                ) {
                    return Err("sampler");
                }
                return match (tex.index(), self.index(*mode)?) {
                    (3, 1) => Ok(format!("airSource({coord},{})", self.val(*lod)?)),
                    (4, 0) => Ok(format!("airSdf({coord},plateIndex)")),
                    _ => Err("texture mode"),
                };
            }
            // This fragment runs inside a second material pass. No coverage
            // means no contribution to its premultiplied background.
            A::Fragment(Fragment::Discard) => {
                return Ok(if self.direct {
                    "discard"
                } else {
                    "return vec4f(0)"
                }
                .into());
            }
            _ => return Err("intrinsic"),
        };
        if c.args.len() > 4 {
            return Err("arity");
        }
        Ok(format!(
            "{fun}({})",
            c.args
                .iter()
                .map(|v| self.val(*v))
                .collect::<Result<Vec<_>>>()?
                .join(",")
        ))
    }

    fn emit(mut self, b: &Body, map_slots: &mut vector::Slots) -> Result<(String, u32)> {
        // Bit zero identifies the UV varying. Bits 1 and 2 are the actual
        // sampled image and LOD reads in reachable fragment blocks.
        let mut bindings = u32::from(self.textured);
        let mut gamma = false;
        let mut color_bytes = 0usize;
        let mut gamma_indices = std::collections::BTreeMap::new();
        let mut second_sampler = false;
        let mut second_bias = false;
        let output = if self.fixed && !self.vertex {
            self.e.ep.outputs[0].field
        } else {
            0
        };
        bindings |= output << 7;
        // Color attachment input is fetched at fragment coordinates, before
        // blending. Keep this separate from source texture sampling.
        if self.fixed && !self.vertex && self.e.ep.params.iter().any(|p| p.param == 36) {
            bindings |= 8;
        }
        use InstKind as I;
        // Outside verified sampling loops, blocks run at most once. Branches
        // set the next block and phis read the incoming edge, even at joins.
        let mut code = if matches!(self.profile, 114..=117 | 148) {
            let args = match self.profile {
                114 => "a0:vec4f,a1:vec4f,a2:vec2f",
                117 | 148 => "a0:vec4f,a1:vec2f,a2:vec2f",
                _ => "a0:vec4f,a1:vec2f",
            };
            let grad = if self.profile == 117 {
                "let maskDx=dpdx(a2);let maskDy=dpdy(a2);"
            } else {
                ""
            };
            format!("fn airMaterial({args})->vec4f {{\n{grad}var pc=0u;var prev=0u;\n")
        } else if (111..=113).contains(&self.profile) {
            let a = if self.profile == 111 {
                "vec4f"
            } else {
                "vec2f"
            };
            let ret = if self.profile == 113 {
                "vec4f"
            } else {
                "vec2u"
            };
            let sentinel = if self.profile == 112 {
                "let infinityBits=31744u;"
            } else {
                ""
            };
            format!(
                "fn airBrim(a0:vec4f,a1:{a},a2:vec2f)->{ret} {{\n{sentinel}var pc=0u;var prev=0u;\n"
            )
        } else if vector::is(self.profile) {
            self.vector_header(map_slots)?
        } else if self.map {
            let mut s = maps::header(self.profile)?;
            if self.profile == 77 {
                s.push_str("let gridWidth=fwidth(a1);\n");
            }
            if self.profile == 79 {
                s.push_str("let mapDx=dpdx(a1);let mapDy=dpdy(a1);\n");
            }
            s
        } else if self.siri {
            siri::header(self.profile)?
        } else if self.kernel {
            String::from("fn airImage(a4:vec2u){\nvar pc=0u;var prev=0u;\n")
        } else if self.profile == 93 {
            String::from(
                "fn airBlur(a0:vec4f,a1:vec4f,a2:vec2f,a3:vec2f)->vec4f {\nvar pc=0u;var prev=0u;\n",
            )
        } else if matches!(self.profile, 81..=91 | 94 | 95 | blur::SINGLE) {
            String::from("fn airBlur(a0:vec4f,a1:vec2f)->vec4f {\nvar pc=0u;var prev=0u;\n")
        } else if (self.luma || matches!(self.profile, 80 | 92)) && self.vertex {
            String::from(
                "fn airVertex(a0:vec4f,a1:vec2f,a2:vec4f)->AirVertex {\nvar pc=0u;var prev=0u;\n",
            )
        } else if self.luma {
            String::from(
                "fn airLuma(a0:vec4f,a1:vec4f,a2:vec2f,a5:vec4f)->vec4f {\nvar pc=0u;var prev=0u;\n",
            )
        } else if self.fixed && self.vertex {
            String::from(
                "fn airVertex(a0:vec4f,a2:vec2f,a3:vec2f,a4:vec4f)->AirVertex {\nvar pc=0u;var prev=0u;\n",
            )
        } else if self.textured {
            String::from(
                "fn airTextured(a10:vec4f,a6:vec2f,a7:vec2f,a11:vec4f,a36:vec4f,a37:vec4f)->vec4f {let a0=a11;\nvar pc=0u;var prev=0u;\n",
            )
        } else if self.fixed {
            String::from(
                "fn airColor(a10:vec4f,a11:vec4f,a36:vec4f,a37:vec4f)->vec4f {let a0=a11;\nvar pc=0u;var prev=0u;\n",
            )
        } else if self.vertex {
            String::from(
                "fn airVertex(a0:vec4f,a1:vec2f,a2:vec2f)->AirVertex {\nvar pc=0u;var prev=0u;\n",
            )
        } else {
            String::from(
                "fn airGlass(a0:vec4f,a1:vec2f,a2:vec2f,plateIndex:u32,footprint:f32)->vec4f {\nvar pc=0u;var prev=0u;\n",
            )
        };
        if self.fixed {
            code.push_str("let infinityBits=31744u;\n");
        }
        for (id, inst) in b.insts.iter() {
            if self.fixed
                && let I::Alloca { ty, count, .. } = inst.kind
            {
                if !matches!(self.ty(ty)?, Type::Int(32)) || self.index(count)? != 1 {
                    return Err("unsupported fixed stack allocation");
                }
                writeln!(code, "var tmp{}:u32;", id.index()).unwrap();
                continue;
            }
            let ty = match self.ty(inst.ty)? {
                Type::Void | Type::Ptr { .. } => continue,
                Type::Struct { .. }
                    if self.vertex
                        && (matches!(&inst.kind, I::InsertValue { .. })
                            || vector::is_stroke(self.profile)
                                && matches!(&inst.kind, I::Phi { .. })) =>
                {
                    "AirVertex".to_string()
                }
                Type::Struct { .. }
                    if (self.fixed || self.profile == 113)
                        && matches!(&inst.kind, I::InsertValue { .. }) =>
                {
                    "vec4f".to_string()
                }
                Type::Struct { .. }
                    if matches!(self.profile, 112 | 113)
                        && matches!(&inst.kind,I::Call(c) if matches!(c.args.first(),Some(Value::Arg(a)) if a.index()==3)) =>
                {
                    "vec4u".to_string()
                }
                Type::Struct { .. } if matches!(&inst.kind, I::Call(_)) => "vec4f".to_string(),
                _ => self.name(inst.ty)?,
            };
            writeln!(code, "var v{}:{ty};", id.index()).unwrap();
        }
        let loops = if self.fixed
            || matches!(self.profile, 102 | 104 | 106 | 108..=110 | 112 | 119..=137)
        {
            self.glass_loops(b)?
        } else {
            vec![]
        };
        let blocks = order(b, &loops)?;
        if self.profile == 112
            && (blocks.iter().map(|b| b.index()).ne([0, 1, 4, 5, 6, 3, 2])
                || loops
                    .iter()
                    .map(|(from, to, _)| (from.index(), to.index()))
                    .ne([(3, 1), (6, 4)]))
        {
            return Err("jump loops");
        }
        for &(from, to, _) in &loops {
            if self.profile == 112 {
                continue;
            }
            let Some(i) = blocks.iter().position(|x| *x == to) else {
                return Err("loop entry");
            };
            if !(to.index()..=from.index())
                .enumerate()
                .all(|(offset, expected)| {
                    blocks.get(i + offset).map(|x| x.index()) == Some(expected)
                })
            {
                return Err("loop order");
            }
        }
        for block in blocks {
            if let Some((_, _, bound)) = loops.iter().find(|(_, to, _)| *to == block) {
                let i = block.index();
                writeln!(code, "for(var tap{i}=0u;tap{i}<{bound}u;tap{i}++){{").unwrap();
            }
            let idx = block.index();
            writeln!(code, "if (pc=={idx}u) {{").unwrap();
            for id in b.blocks.get(block).ok_or("block")?.inst_ids() {
                let inst = b.insts.get(id).ok_or("instruction")?;
                let dst = format!("v{}", id.index());
                let val = |v: &Value| self.val(*v);
                let bin =
                    |op: &str, a: &Value, b: &Value| Ok(format!("({} {op} {})", val(a)?, val(b)?));
                let expr = match &inst.kind {
                    I::Alloca { ty, count, .. }
                        if (vector::is_stroke(self.profile) || self.profile == vector::SHADOW) =>
                    {
                        if self.index(*count)? != 1 {
                            return Err("vector stack");
                        }
                        if self.profile == vector::SHADOW {
                            let Type::Array { len: 4, elem } = self.ty(*ty)? else {
                                return Err("corner count");
                            };
                            if !matches!(self.shape(*elem)?, (Type::Half, 2)) {
                                return Err("corner type");
                            }
                        }
                        continue;
                    }
                    I::Gep {
                        base: Value::Inst(i),
                        ..
                    } if (vector::is_stroke(self.profile) || self.profile == vector::SHADOW)
                        && matches!(b.insts.get(*i).map(|x| &x.kind), Some(I::Alloca { .. })) =>
                    {
                        continue;
                    }
                    I::Store { ptr, val: x, .. } if self.profile == vector::SHADOW => {
                        format!("{}={}", self.corner(*ptr, b)?, val(x)?)
                    }
                    I::Load { ptr, .. }
                        if self.profile == vector::SHADOW && self.stack_gep(*ptr, b).is_some() =>
                    {
                        self.corner(*ptr, b)?
                    }
                    I::Cast {
                        op: CastOp::Bitcast,
                        v,
                    } if self.profile == vector::SHADOW
                        && matches!(self.shape(inst.ty)?, (Type::Int(8), 4)) =>
                    {
                        format!("((vec4u({}) >> vec4u(0,8,16,24)) & vec4u(255))", val(v)?)
                    }
                    I::Cast {
                        op: CastOp::SExt,
                        v,
                    } if (vector::is_stroke(self.profile) || self.profile == vector::SHADOW)
                        && matches!(self.ty(inst.ty)?, Type::Int(64))
                        && matches!(
                            self.ty(self
                                .e
                                .module
                                .value_ty(self.e.func, *v)
                                .ok_or("vector index")?)?,
                            Type::Int(32)
                        ) =>
                    {
                        val(v)?
                    }
                    // The AIR helper returns the same five fields followed
                    // by eight padding bytes, which do not cross stage I/O.
                    I::InsertValue { agg, indices, .. }
                        if vector::is_stroke(self.profile) && matches!(&**indices, [5, 0..=7]) =>
                    {
                        val(agg)?
                    }
                    I::ExtractValue { agg, indices }
                        if vector::is_stroke(self.profile) && matches!(&**indices, [0..=4]) =>
                    {
                        format!("{}.f{}", val(agg)?, indices[0])
                    }
                    I::Load { ptr, .. }
                        if vector::is_stroke(self.profile) && self.stack_gep(*ptr, b).is_some() =>
                    {
                        if !matches!(self.ty(inst.ty)?, Type::Int(8)) {
                            return Err("stroke padding");
                        }
                        "0u".to_string()
                    }
                    I::Gep { indices, .. }
                        if vector::is_stroke(self.profile)
                            && matches!(&**indices, [_, _, Value::Inst(_)]) =>
                    {
                        continue;
                    }
                    I::Select { .. }
                        if vector::is_stroke(self.profile)
                            && matches!(self.ty(inst.ty)?, Type::Ptr { .. }) =>
                    {
                        continue;
                    }
                    I::Load {
                        ptr: Value::Inst(i),
                        ..
                    } if vector::is_stroke(self.profile) && self.addresses[i.index()].is_none() => {
                        self.stroke_load(*i, inst.ty, b, map_slots)?
                    }
                    I::Call(c)
                        if vector::is(self.profile)
                            && matches!(&c.callee,Callee::Air{op:A::Texture(t),..} if matches!(t.op,TexOp::Sample{compare:false,..})) =>
                    {
                        self.vector_sample(c, map_slots)?
                    }
                    I::Call(c)
                        if matches!(self.profile, 112 | 113)
                            && matches!(
                                &c.callee,
                                Callee::Air {
                                    op: A::Sampler(_),
                                    ..
                                }
                            )
                            && c.args.is_empty() =>
                    {
                        continue;
                    }
                    // The second output is write-masked by the pipeline.
                    I::InsertValue {
                        agg,
                        val: part,
                        indices,
                    } if self.profile == 113 => {
                        let v = match &**indices {
                            [0] => val(part)?,
                            [1] => val(agg)?,
                            _ => return Err("outline output"),
                        };
                        writeln!(code, "{dst}={v};").unwrap();
                        continue;
                    }
                    I::Alloca { .. } if self.fixed => continue,
                    I::Store {
                        ptr: Value::Inst(i),
                        val: x,
                        ..
                    } if self.fixed
                        && matches!(b.insts.get(*i).map(|x| &x.kind), Some(I::Alloca { .. })) =>
                    {
                        format!("tmp{}={}", i.index(), val(x)?)
                    }
                    I::Load {
                        ptr: Value::Inst(i),
                        ..
                    } if self.fixed
                        && matches!(b.insts.get(*i).map(|x| &x.kind), Some(I::Alloca { .. })) =>
                    {
                        format!("tmp{}", i.index())
                    }
                    I::Cast {
                        op: CastOp::Bitcast,
                        v,
                    } if self.fixed && matches!(self.shape(inst.ty)?, (Type::Int(16), 2..=4)) => {
                        let lanes = self.shape(inst.ty)?.1;
                        let src = self.e.module.value_ty(self.e.func, *v).ok_or("half cast")?;
                        if !matches!(self.shape(src)?, (Type::Half, n) if n == lanes) {
                            return Err("half vector cast");
                        }
                        // WGSL widens half to f32. Preserve the bits of each original
                        // channel, including RGB-only transforms without an alpha lane.
                        let x = val(v)?;
                        let xy = format!("pack2x16float({x}.xy)&65535u,pack2x16float({x}.xy)>>16u");
                        match lanes {
                            2 => format!("vec2u({xy})"),
                            3 => format!("vec3u({xy},pack2x16float(vec2f({x}.z,0.0))&65535u)"),
                            _ => format!(
                                "vec4u({xy},pack2x16float({x}.zw)&65535u,pack2x16float({x}.zw)>>16u)"
                            ),
                        }
                    }
                    // GammaLUTs is two arrays of 32768 half values, indexed
                    // by the high fifteen bits of each half-precision channel.
                    I::Gep {
                        src_ty,
                        base: Value::Arg(a),
                        indices,
                        ..
                    } if self.fixed && a.index() == 18 => {
                        let [zero, table, index] = &**indices else {
                            return Err("gamma lookup");
                        };
                        let table = self.index(*table)?;
                        if self.index(*zero)? != 0
                            || table > 1
                            || self.layout.alloc_size(*src_ty) != Some(131072)
                            || self.layout.field_offsets(*src_ty) != Some(&[0, 65536][..])
                        {
                            return Err("gamma table layout");
                        }
                        let x = val(index)?;
                        gamma_indices
                            .insert(id.index(), format!("({}u+({x}&32767u))", table * 32768));
                        continue;
                    }
                    I::Load {
                        ptr: Value::Inst(i),
                        ..
                    } if gamma_indices.contains_key(&i.index())
                        && matches!(self.ty(inst.ty)?, Type::Half) =>
                    {
                        let x = &gamma_indices[&i.index()];
                        gamma = true;
                        format!("unpack2x16float(gammaTables[{x}>>1u])[{x}&1u]")
                    }
                    I::Cast {
                        op: CastOp::Bitcast,
                        v,
                    } if (self.profile == 112 || self.fixed)
                        && matches!(self.ty(inst.ty)?, Type::Int(16))
                        && matches!(
                            self.ty(self.e.module.value_ty(self.e.func, *v).ok_or("bitcast")?)?,
                            Type::Half
                        ) =>
                    {
                        format!("(pack2x16float(vec2f({},0.0))&65535u)", val(v)?)
                    }
                    I::FCmp {
                        pred: FloatPredicate::Ult,
                        a,
                        b,
                        ..
                    } if self.profile == 113 => format!("!{}", bin(">=", a, b)?),
                    I::Gep { base, indices, .. }
                        if matches!(self.profile, 81..=91 | blur::SINGLE) =>
                    {
                        self.addresses[id.index()] = Some(self.blur_gep(*base, indices)?);
                        continue;
                    }
                    I::Call(c)
                        if (self.profile >= 118 || self.fixed)
                            && matches!(&c.callee, Callee::Air{op:A::Derivative(d),..} if d.op==DerivativeOp::Fwidth) =>
                    {
                        // Distance is produced by different branches for each shape. Rejoin
                        // the quad before taking the derivative, outside the PC condition.
                        let [a] = &*c.args else {
                            return Err("SDF derivative");
                        };
                        let w = format!("fwidth({})", val(a)?);
                        let expr = if matches!(self.shape(inst.ty)?.0, Type::Half) {
                            format!("quantizeToF16({w})")
                        } else {
                            w
                        };
                        writeln!(code, "}} {dst}={expr}; if(pc=={idx}u){{").unwrap();
                        continue;
                    }
                    I::ICmp {
                        pred: pred @ (IntPredicate::Sgt | IntPredicate::Slt),
                        a,
                        b,
                    } if self.profile >= 118 || self.fixed => {
                        let op = if *pred == IntPredicate::Sgt { ">" } else { "<" };
                        format!("(bitcast<i32>({}) {op} bitcast<i32>({}))", val(a)?, val(b)?)
                    }
                    I::Gep {
                        base: Value::Arg(a),
                        indices,
                        ..
                    } if matches!(self.profile, 127 | 137)
                        && a.index() == 4
                        && indices.len() == 3
                        && indices.iter().all(|i| self.index(*i) == Ok(0)) =>
                    {
                        self.addresses[id.index()] = Some(self.addr(Value::Arg(*a))?);
                        continue;
                    }
                    I::Br { dest, .. } => format!("prev={idx}u; pc={}u", dest.index()),
                    I::Switch {
                        v, default, cases, ..
                    } if matches!(self.profile, 117 | vector::HILLSHADE) => {
                        if !matches!(
                            self.ty(self
                                .e
                                .module
                                .value_ty(self.e.func, *v)
                                .ok_or("switch type")?)?,
                            Type::Int(32)
                        ) {
                            return Err("material switch");
                        }
                        let selector = val(v)?;
                        writeln!(code, "prev={idx}u; pc={}u;", default.index()).unwrap();
                        for (value, dest) in cases.iter() {
                            let key = u32::try_from(*value).map_err(|_| "switch case")?;
                            writeln!(code, "if({selector}=={key}u){{pc={}u;}}", dest.index())
                                .unwrap();
                        }
                        continue;
                    }
                    I::CondBr { c, t, f, .. } => format!(
                        "prev={idx}u; pc=select({}u,{}u,{})",
                        f.index(),
                        t.index(),
                        val(c)?
                    ),
                    I::Ret(None) if self.kernel => "return".to_string(),
                    // A fixed fragment can fold to a constant structure.
                    // check_fixed guarantees that attachment zero is its only
                    // exported field, even when inactive outputs contain NaNs.
                    I::Ret(Some(Value::Const(id))) if self.fixed && !self.vertex => {
                        let c = self.e.module.consts().get(*id).ok_or("fixed constant")?;
                        let Const::Aggregate(fields) = &c.value else {
                            return Err("fixed return");
                        };
                        if !matches!(self.ty(c.ty)?, Type::Struct { .. }) {
                            return Err("fixed aggregate");
                        }
                        format!(
                            "return {}",
                            self.literal(*fields.get(output as usize).ok_or("fixed output")?, 0)?
                        )
                    }
                    I::Ret(Some(v)) => format!("return {}", val(v)?),
                    I::Phi { .. }
                        if self.fixed && matches!(self.ty(inst.ty)?, Type::Ptr { .. }) =>
                    {
                        continue;
                    }
                    I::Phi { incoming, .. } => {
                        if incoming.len() > 128 {
                            return Err("phi count");
                        }
                        for (v, from) in incoming.iter() {
                            writeln!(code, "if(prev=={}u){{{dst}={};}}", from.index(), val(v)?)
                                .unwrap();
                        }
                        continue;
                    }
                    I::InsertValue {
                        agg,
                        val: part,
                        indices,
                    } if (self.siri || self.map || self.profile == 92)
                        && self.vertex
                        && indices.len() == 1 =>
                    {
                        let field = indices[0];
                        if let Value::Const(cid) = agg {
                            writeln!(code, "{dst}=AirVertex();").unwrap();
                            if let Some(Const::Aggregate(items)) =
                                self.e.module.consts().get(*cid).map(|c| &c.value)
                            {
                                for (i, c) in items.iter().enumerate() {
                                    writeln!(code, "{dst}.f{i}={};", self.literal(*c, 0)?).unwrap();
                                }
                            }
                        } else {
                            writeln!(code, "{dst}={};", val(agg)?).unwrap();
                        }
                        writeln!(code, "{dst}.f{field}={};", val(part)?).unwrap();
                        continue;
                    }
                    I::Gep {
                        src_ty,
                        base,
                        indices,
                        ..
                    } if vector::is(self.profile) => {
                        self.addresses[id.index()] = Some(self.fixed_gep(*src_ty, *base, indices)?);
                        continue;
                    }
                    I::Gep {
                        base: Value::Arg(a),
                        indices,
                        ..
                    } if self.map => {
                        self.addresses[id.index()] = Some(self.map_gep(a.index(), indices)?);
                        continue;
                    }
                    I::Gep {
                        base: Value::Arg(a),
                        indices,
                        ..
                    } if self.siri => {
                        self.siri_gep(id, a.index(), indices)?;
                        continue;
                    }
                    // Specialization keeps inactive fields in the packed
                    // aggregate. Only export the validated live locations.
                    I::InsertValue {
                        agg,
                        val: part,
                        indices,
                    } if self.fixed && indices.len() == 1 => {
                        let field = indices[0];
                        if self.vertex {
                            let before = if matches!(agg, Value::Const(_)) {
                                "AirVertex()".to_owned()
                            } else {
                                val(agg)?
                            };
                            writeln!(code, "{dst}={before};").unwrap();
                            if !self.e.ep.outputs.iter().any(|o| o.field == field) {
                                continue;
                            }
                            let active = match field {
                                0 => "position",
                                7 if self.e.ep.outputs.iter().any(|o| o.field == 7) => {
                                    // WebGPU point-list primitives have size one.
                                    if !matches!(part,Value::Const(id) if matches!(self.e.module.consts().get(*id).map(|c|&c.value),Some(Const::Float(0x3f800000))))
                                    {
                                        return Err("non-unit point");
                                    }
                                    continue;
                                }
                                2 | 8 if self.textured => "uv",
                                3 | 9 if self.textured => "uv1",
                                6 | 12 => "color",
                                _ => continue,
                            };
                            writeln!(code, "{dst}.{active}={};", val(part)?).unwrap();
                        } else {
                            let value = if field == output {
                                val(part)?
                            } else if matches!(agg, Value::Const(_)) {
                                "vec4f(0)".into()
                            } else {
                                val(agg)?
                            };
                            writeln!(code, "{dst}={value};").unwrap();
                        }
                        continue;
                    }
                    I::Call(c)
                        if self.fixed
                            && matches!(&c.callee,Callee::Air{op:A::Texture(t),..} if matches!(t.op,TexOp::GetNull)) =>
                    {
                        continue;
                    }
                    I::InsertValue {
                        agg,
                        val: part,
                        indices,
                    } if self.vertex && indices.len() == 1 => {
                        let fields = if self.luma {
                            ["position", "color", "uv"]
                        } else {
                            ["position", "uv", "sdf"]
                        };
                        let field = fields.get(indices[0] as usize).ok_or("vertex field")?;
                        let before = if let Value::Const(cid) = agg {
                            if !matches!(
                                self.e.module.consts().get(*cid).map(|c| &c.value),
                                Some(Const::Undef | Const::Poison | Const::Null)
                            ) {
                                return Err("aggregate");
                            }
                            "AirVertex()".to_owned()
                        } else {
                            val(agg)?
                        };
                        writeln!(code, "{dst}={before}; {dst}.{field}={};", val(part)?).unwrap();
                        continue;
                    }
                    I::Gep {
                        base: Value::Arg(a),
                        indices,
                        ..
                    } if self.vertex => {
                        let mut addr = self.addr(Value::Arg(*a))?;
                        let i = match (&**indices, a.index()) {
                            ([z, f, i], 3 | 5) if self.index(*z)? == 0 && self.index(*f)? == 0 => {
                                self.index(*i)?
                            }
                            ([i], 4 | 6) => self.index(*i)?,
                            _ => return Err("matrix addressing"),
                        };
                        if i >= (addr.end - addr.base) / 16 {
                            return Err("matrix bounds");
                        }
                        addr.base += i * 16;
                        self.addresses[id.index()] = Some(addr);
                        continue;
                    }
                    I::Gep {
                        src_ty,
                        base,
                        indices,
                        ..
                    } if self.fixed && !self.vertex => {
                        self.addresses[id.index()] = Some(self.fixed_gep(*src_ty, *base, indices)?);
                        continue;
                    }
                    I::Gep {
                        src_ty,
                        base,
                        indices,
                        ..
                    } => {
                        let [zero, field] = &**indices else {
                            return Err("GEP shape");
                        };
                        if self.index(*zero)? != 0 {
                            return Err("GEP base");
                        }
                        let mut addr = self.addr(*base)?;
                        let off = *self
                            .layout
                            .field_offsets(*src_ty)
                            .and_then(|fields| fields.get(self.index(*field).ok()?))
                            .ok_or("field")?;
                        if off >= (addr.end - addr.base) as u64 {
                            return Err("field bounds");
                        }
                        addr.base += off as usize;
                        self.addresses[id.index()] = Some(addr);
                        continue;
                    }
                    I::Load { ptr, .. } => {
                        if self.fixed
                            && !self.vertex
                            && matches!(ptr,Value::Arg(a) if a.index()==15)
                        {
                            bindings |= 4;
                        }
                        if self.fixed && !self.vertex {
                            let a = self.addr(*ptr)?;
                            if a.base == 8 {
                                bindings |= 16;
                            }
                            if a.base == 4 {
                                second_bias = true;
                            }
                            if a.base >= 464 {
                                let width = self
                                    .layout
                                    .store_size(inst.ty)
                                    .filter(|n| *n <= 16)
                                    .ok_or("color uniform width")?;
                                color_bytes = color_bytes
                                    .max((a.base - 464 + width as usize).next_multiple_of(8));
                            } else if a.base >= 16 {
                                // The upper bits store the aligned footprint of
                                // fragment buffer 1. Do not copy unused tails.
                                let width = self
                                    .layout
                                    .store_size(inst.ty)
                                    .filter(|n| *n <= 16)
                                    .ok_or("uniform width")?;
                                let bytes = (a.base - 16 + width as usize).next_multiple_of(16);
                                if bytes > 272 {
                                    return Err("fixed uniform range");
                                }
                                bindings =
                                    (bindings & 255) | ((bindings >> 8).max(bytes as u32) << 8);
                            }
                        }
                        if vector::is(self.profile) {
                            let at = self.addr(*ptr)?.base;
                            let bytes = self
                                .layout
                                .store_size(inst.ty)
                                .filter(|n| *n <= 16)
                                .ok_or("map load width")?;
                            vector::record_load(map_slots, at, bytes as usize)?;
                        }
                        self.load(inst.ty, *ptr)?
                    }
                    I::BinOp {
                        op: BinOp::Add,
                        a,
                        b,
                        ..
                    } if self.kernel && matches!(self.shape(inst.ty)?, (Type::Int(16), 2)) => {
                        format!("({} & vec2u(65535u))", bin("+", a, b)?)
                    }
                    I::BinOp { op, a, b, .. } => bin(
                        match op {
                            BinOp::Add
                                if matches!(self.profile, 102 | 104 | 106 | 108..=110 | 119..=137)
                                    && matches!(self.ty(inst.ty)?, Type::Int(32)) =>
                            {
                                "+"
                            }
                            BinOp::Or if self.profile >= 118 => "|",
                            BinOp::And if self.profile == 112 || self.fixed => "&",
                            BinOp::Add if self.fixed || matches!(self.profile, 112 | 117) => "+",
                            BinOp::Mul if self.profile == 112 || vector::is(self.profile) => "*",
                            BinOp::Sub if self.profile == 112 || vector::is(self.profile) => "-",
                            BinOp::Add if vector::is(self.profile) => "+",
                            BinOp::UDiv if vector::is(self.profile) => "/",
                            BinOp::Xor
                                if self.profile == vector::HILLSHADE
                                    && matches!(self.ty(inst.ty)?, Type::Int(32)) =>
                            {
                                "^"
                            }
                            BinOp::Xor
                                if self.profile == 113
                                    && matches!(self.ty(inst.ty)?, Type::Int(1)) =>
                            {
                                "!="
                            }
                            BinOp::Shl if self.siri => "<<",
                            BinOp::LShr if self.siri || self.fixed => ">>",
                            BinOp::And if self.siri => "&",
                            BinOp::And
                                if self.kernel && matches!(self.ty(inst.ty)?, Type::Int(32)) =>
                            {
                                "&"
                            }
                            BinOp::FAdd => "+",
                            BinOp::FSub => "-",
                            BinOp::FMul => "*",
                            BinOp::FDiv => "/",
                            _ => return Err("binop"),
                        },
                        a,
                        b,
                    )?,
                    I::FNeg { v, .. } => format!("-({})", val(v)?),
                    I::Cast {
                        op: CastOp::FPTrunc | CastOp::FPExt,
                        v,
                    } => val(v)?,
                    I::Cast {
                        op: CastOp::ZExt,
                        v,
                    } if (self.fixed || self.profile == vector::HILLSHADE)
                        && matches!(self.ty(inst.ty)?, Type::Int(8 | 16 | 32))
                        && matches!(
                            self.ty(self.e.module.value_ty(self.e.func, *v).ok_or("flag cast")?)?,
                            Type::Int(1)
                        ) =>
                    {
                        format!("select(0u,1u,{})", val(v)?)
                    }
                    I::Cast {
                        op: CastOp::ZExt,
                        v,
                    } if (self.siri || self.fixed || vector::is(self.profile))
                        && matches!(
                            self.ty(self.e.module.value_ty(self.e.func, *v).ok_or("cast")?)?,
                            Type::Int(16)
                        ) =>
                    {
                        val(v)?
                    }
                    I::Cast {
                        op: CastOp::ZExt,
                        v,
                    } if matches!(
                        self.ty(self.e.module.value_ty(self.e.func, *v).ok_or("cast")?)?,
                        Type::Int(8)
                    ) =>
                    {
                        val(v)?
                    }
                    I::FCmp {
                        pred: FloatPredicate::Uge,
                        a,
                        b,
                        ..
                    } => format!("!{}", bin("<", a, b)?),
                    I::FCmp {
                        pred: FloatPredicate::Ule,
                        a,
                        b,
                        ..
                    } => format!("!{}", bin(">", a, b)?),
                    I::FCmp {
                        pred: FloatPredicate::Ugt,
                        a,
                        b,
                        ..
                    } if self.profile == vector::HILLSHADE => format!("!{}", bin("<=", a, b)?),
                    I::FCmp { pred, a, b, .. } => bin(
                        match pred {
                            FloatPredicate::Ole => "<=",
                            FloatPredicate::Oge => ">=",
                            FloatPredicate::Olt => "<",
                            FloatPredicate::Ogt => ">",
                            FloatPredicate::Oeq => "==",
                            FloatPredicate::Une => "!=",
                            _ => return Err("pred"),
                        },
                        a,
                        b,
                    )?,
                    I::ICmp {
                        pred: IntPredicate::Ult,
                        a,
                        b,
                    } => bin("<", a, b)?,
                    I::ICmp {
                        pred: IntPredicate::Ne,
                        a,
                        b,
                    } => bin("!=", a, b)?,
                    I::ICmp {
                        pred: IntPredicate::Eq,
                        a,
                        b,
                    } => bin("==", a, b)?,
                    I::Select { c, t, f, .. } => {
                        format!("select({},{},{})", val(f)?, val(t)?, val(c)?)
                    }
                    I::ExtractElement {
                        vec,
                        idx: Value::Inst(i),
                    } if self.fixed => format!("{}[v{}]", val(vec)?, i.index()),
                    I::InsertElement {
                        vec,
                        elt,
                        idx: Value::Inst(i),
                    } if self.fixed || self.profile == vector::HILLSHADE => {
                        writeln!(
                            code,
                            "{dst}={}; {dst}[v{}]={};",
                            val(vec)?,
                            i.index(),
                            val(elt)?
                        )
                        .unwrap();
                        continue;
                    }
                    I::ExtractElement { vec, idx } => {
                        format!("{}[{}]", val(vec)?, self.index(*idx)?)
                    }
                    I::InsertElement { vec, elt, idx } => {
                        writeln!(
                            code,
                            "{dst}={}; {dst}[{}]={};",
                            val(vec)?,
                            self.index(*idx)?,
                            val(elt)?
                        )
                        .unwrap();
                        continue;
                    }
                    I::ShuffleVector { a, b, mask } => {
                        let (_, n) =
                            self.shape(self.e.module.value_ty(self.e.func, *a).ok_or("shuffle")?)?;
                        if mask.len() > 4 {
                            return Err("shuffle lanes");
                        }
                        let mut parts = vec![];
                        for lane in mask.iter() {
                            let i = lane.unwrap_or(0);
                            parts.push(format!("{}[{}]", val(if i < n { a } else { b })?, i % n));
                        }
                        format!("{}({})", self.name(inst.ty)?, parts.join(","))
                    }
                    I::ExtractValue { agg, indices } if **indices == [0] => val(agg)?,
                    I::Call(c) => {
                        if self.fixed
                            && matches!(&c.callee,Callee::Air{op:A::Texture(t),..} if matches!(t.op,TexOp::Sample{..}))
                        {
                            bindings |= if matches!(c.args.get(1),Some(Value::Arg(a)) if a.index()==40)
                            {
                                second_sampler = true;
                                64
                            } else if matches!(c.args.get(1), Some(Value::Const(_))) {
                                if self.fixed_arg(c.args[0]) == Some(24) {
                                    64
                                } else {
                                    32
                                }
                            } else {
                                2
                            };
                            // Form derivatives after the specialized coordinate
                            // transform, including sub-rectangle clamping.
                            if matches!(c.args.get(1), Some(Value::Arg(_))) {
                                let sample = self.call(c)?;
                                writeln!(
                                    code,
                                    "}} let tex{dst}={sample}; if(pc=={idx}u){{{dst}=tex{dst};"
                                )
                                .unwrap();
                                continue;
                            }
                        }
                        self.call(c)?
                    }
                    _ => return Err("instruction kind"),
                };
                if matches!(self.ty(inst.ty)?, Type::Void) {
                    writeln!(code, "{expr};").unwrap();
                } else if matches!(self.shape(inst.ty)?.0, Type::Half) {
                    writeln!(code, "{dst}=quantizeToF16({expr});").unwrap();
                } else {
                    writeln!(code, "{dst}={expr};").unwrap();
                }
                if code.len() > MAX_SOURCE {
                    return Err("source size");
                }
            }
            code.push_str("}\n");
            if loops.iter().any(|(from, _, _)| *from == block) {
                code.push_str("}\n");
            }
        }
        code.push_str(if self.kernel {
            "}\n"
        } else if matches!(self.profile, 111 | 112) {
            "return vec2u();\n}\n"
        } else if self.profile == 69 {
            "return 0.0;\n}\n"
        } else if self.vertex {
            "return AirVertex();\n}\n"
        } else {
            "return vec4f(0);\n}\n"
        });
        if self.fixed && !self.vertex && self.e.ep.params.iter().any(|p| p.param == 37) {
            bindings |= 1 << 24;
        }
        if self.fixed && self.vertex && self.e.ep.outputs.iter().any(|o| matches!(o.field, 3 | 9)) {
            bindings |= 1 << 25;
        }
        if second_sampler {
            bindings |= 1 << 26;
        }
        if second_bias {
            bindings |= 1 << 27;
        }
        if self.fixed && self.vertex && self.e.ep.params.len() == 3 {
            bindings |= 1 << 28;
        }
        if self.fixed && perspective(self.e, self.vertex) {
            bindings |= 1 << 30;
        }
        bindings |= (u32::from(gamma) << 29) | (((color_bytes / 8) as u32) << 17);
        Ok((code, bindings))
    }
}

fn order(b: &Body, loops: &[(BlockId, BlockId, usize)]) -> Result<Vec<BlockId>> {
    let mut degree = vec![0; b.blocks.len()];
    let mut edges = vec![Vec::new(); b.blocks.len()];
    for (id, block) in b.blocks.iter() {
        let last = b
            .insts
            .get(block.inst_ids().next_back().ok_or("empty block")?)
            .ok_or("terminator")?;
        let next = &mut edges[id.index()];
        match &last.kind {
            InstKind::Br { dest, .. } => next.push(*dest),
            InstKind::Switch { default, cases, .. } if cases.len() <= 18 => {
                next.push(*default);
                next.extend(cases.iter().map(|(_, dest)| *dest));
            }
            InstKind::CondBr { t, f, .. } => {
                next.push(*t);
                if !loops.iter().any(|(from, to, _)| *from == id && to == f) {
                    next.push(*f);
                }
            }
            InstKind::Ret(_) => {}
            _ => return Err("control flow"),
        }
        for dest in next {
            degree[dest.index()] += 1;
        }
    }
    let mut reachable = vec![false; degree.len()];
    if let Some(first) = reachable.first_mut() {
        *first = true;
    }
    let mut order = vec![];
    for _ in 0..degree.len() {
        let i = degree.iter().position(|d| *d == 0).ok_or("loop")?;
        degree[i] = -1;
        if reachable[i] {
            order.push(BlockId::new(i as u32));
        }
        for dest in &edges[i] {
            if reachable[i] {
                reachable[dest.index()] = true;
            }
            degree[dest.index()] -= 1;
        }
    }
    Ok(order)
}

// Each browser worker owns its own instance, with no imported memory or
// host callbacks. Pointers stay valid until the next call that mutates them.
static INPUT: Mutex<Vec<u8>> = Mutex::new(Vec::new());
static OUTPUT: Mutex<(String, u32, vector::Slots)> = Mutex::new((String::new(), 0, [0; 9]));
#[unsafe(no_mangle)]
pub extern "C" fn reserve(size: usize) -> *mut u8 {
    if size == 0 || size > MAX_LIBRARY {
        return std::ptr::null_mut();
    }
    let mut buf = INPUT.lock().unwrap();
    buf.resize(size, 0);
    buf.as_mut_ptr()
}
#[unsafe(no_mangle)]
pub extern "C" fn image_profile() -> usize {
    filter_profile(&INPUT.lock().unwrap()).unwrap_or_default()
}
#[unsafe(no_mangle)]
pub extern "C" fn compile(profile: usize) -> i32 {
    compile_with_constants(profile, 0)
}
#[unsafe(no_mangle)]
pub extern "C" fn compile_with_constants(profile: usize, constant_len: usize) -> i32 {
    let mut out = OUTPUT.lock().unwrap();
    let input = INPUT.lock().unwrap();
    if constant_len > input.len() {
        *out = (String::new(), 0, [0; 9]);
        return 0;
    }
    let (library, params) = input.split_at(input.len() - constant_len);
    let mut slots = [0; 9];
    match specialized(library, profile, params, &mut slots) {
        Ok((code, bits)) => {
            *out = (code, bits, slots);
            out.0.len() as i32
        }
        Err(e) => {
            *out = (e.to_string(), 0, [0; 9]);
            -(out.0.len() as i32)
        }
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn compile_generic_compute(entry_len: usize, constant_len: usize) -> i32 {
    let mut out = OUTPUT.lock().unwrap();
    let input = INPUT.lock().unwrap();
    if entry_len == 0 || entry_len > 256 || entry_len + constant_len > input.len() {
        *out = (String::new(), 0, [0; 9]);
        return 0;
    }
    let lib_len = input.len() - entry_len - constant_len;
    let lib = &input[..lib_len];
    let entry_bytes = &input[lib_len..lib_len + entry_len];
    let params = &input[lib_len + entry_len..];
    let Ok(entry_name) = std::str::from_utf8(entry_bytes) else {
        *out = ("utf8".to_string(), 0, [0; 9]);
        return -4;
    };
    match generic_compute::compile_generic(lib, entry_name, params) {
        Ok(code) => {
            *out = (code, 0, [0; 9]);
            out.0.len() as i32
        }
        Err(e) => {
            *out = (e.to_string(), 0, [0; 9]);
            -(out.0.len() as i32)
        }
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn compile_generic_render(
    vs_lib_len: usize,
    vs_name_len: usize,
    vs_const_len: usize,
    fs_lib_len: usize,
    fs_name_len: usize,
    fs_const_len: usize,
) -> i32 {
    let mut out = OUTPUT.lock().unwrap();
    let input = INPUT.lock().unwrap();
    let Some(total) = vs_lib_len
        .checked_add(vs_name_len)
        .and_then(|n| n.checked_add(vs_const_len))
        .and_then(|n| n.checked_add(fs_lib_len))
        .and_then(|n| n.checked_add(fs_name_len))
        .and_then(|n| n.checked_add(fs_const_len))
    else {
        *out = (String::new(), 0, [0; 9]);
        return 0;
    };
    if vs_name_len == 0 || vs_name_len > 256 || fs_name_len > 256 || total != input.len() {
        *out = (String::new(), 0, [0; 9]);
        return 0;
    }
    let mut at = 0usize;
    let vs_lib = &input[at..at + vs_lib_len];
    at += vs_lib_len;
    let vs_name_bytes = &input[at..at + vs_name_len];
    at += vs_name_len;
    let vs_params = &input[at..at + vs_const_len];
    at += vs_const_len;
    let fs_lib = &input[at..at + fs_lib_len];
    at += fs_lib_len;
    let fs_name_bytes = &input[at..at + fs_name_len];
    at += fs_name_len;
    let fs_params = &input[at..at + fs_const_len];
    let (Ok(vs_name), Ok(fs_name)) = (
        std::str::from_utf8(vs_name_bytes),
        std::str::from_utf8(fs_name_bytes),
    ) else {
        *out = ("utf8".to_string(), 0, [0; 9]);
        return -4;
    };
    match generic_render::compile_generic_render(
        vs_lib, vs_name, vs_params, fs_lib, fs_name, fs_params,
    ) {
        Ok(code) => {
            *out = (code, 0, [0; 9]);
            out.0.len() as i32
        }
        Err(e) => {
            *out = (e.to_string(), 0, [0; 9]);
            -(out.0.len() as i32)
        }
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn result() -> *const u8 {
    OUTPUT.lock().unwrap().0.as_ptr()
}
#[unsafe(no_mangle)]
pub extern "C" fn textured_stage() -> bool {
    OUTPUT.lock().unwrap().1 & 1 != 0
}
#[unsafe(no_mangle)]
pub extern "C" fn fixed_bindings() -> u32 {
    OUTPUT.lock().unwrap().1
}
#[unsafe(no_mangle)]
pub extern "C" fn vector_binding(index: usize) -> u32 {
    OUTPUT
        .lock()
        .unwrap()
        .2
        .get(index)
        .copied()
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn graph(terms: Vec<InstKind>) -> Body {
        let mut b = Body {
            insts: Arena::new(),
            blocks: Arena::new(),
        };
        let mut meter = Meter::new(&Budget::with_deadline(None));
        for kind in terms {
            let start = b
                .insts
                .push(
                    Inst {
                        ty: TypeId::new(0),
                        kind,
                    },
                    &mut meter,
                )
                .unwrap();
            let end = InstId::new(start.raw() + 1);
            b.blocks
                .push(
                    Block {
                        start,
                        end,
                        name: None,
                    },
                    &mut meter,
                )
                .unwrap();
        }
        b
    }
    #[test]
    fn order_visits_incoming_edges_before_join() {
        use InstKind::*;
        let val = Value::Arg(ArgIdx::new(0));
        let [_, join, left, right] = [0, 1, 2, 3].map(BlockId::new);
        let b = graph(vec![
            CondBr {
                c: val,
                t: left,
                f: right,
                hints: None,
            },
            Ret(Some(val)),
            Br {
                dest: join,
                hints: None,
            },
            Br {
                dest: join,
                hints: None,
            },
        ]);
        assert_eq!(
            order(&b, &[]).unwrap(),
            [BlockId::new(0), left, right, join]
        );
    }
    #[test]
    fn rejects_back_edges() {
        let b = graph(vec![InstKind::Br {
            dest: BlockId::new(0),
            hints: None,
        }]);
        assert_eq!(order(&b, &[]), Err("loop"));
    }
    #[test]
    fn constant_tables_use_packed_metal_types() {
        let mut data = [0u8; 80];
        data[4] = 50;
        data[8] = 7;
        data[9] = 42;
        data[44] = 53;
        assert!(constants(&data).is_err());
        data[40] = 1;
        let c = constants(&data).unwrap();
        assert_eq!(&*c[&0].bytes, &[7, 42]);
        assert_eq!(&*c[&1].bytes, &[0]);
        assert!(constants(&data[1..]).is_err());
    }
    #[test]
    fn filter_names_select_the_exact_program() {
        for i in 0..2 * FILTERS.len() {
            let p = FIRST_KERNEL + i;
            let name = filter_name(p).unwrap();
            assert_eq!(filter_profile(name.as_bytes()), Some(p));
        }
        assert_eq!(filter_profile(b"D2F10HV"), None);
        assert_eq!(filter_profile(b"D8F18"), None);
        assert_eq!(filter_name(usize::MAX), None);
    }
    #[test]
    fn rejects_bad_libraries() {
        assert!(reserve(0).is_null());
        assert!(reserve(MAX_LIBRARY + 1).is_null());
        for bytes in [&b"MTLB"[..], &[0; 256], &[0xca, 0xfe, 0xba, 0xbe]] {
            assert!(translate(bytes, 0).is_err());
        }
        assert_eq!(translate(&[], 9), Err("profile"));
    }
    #[test]
    fn core_image_profiles_resolve_without_collisions() {
        assert_eq!(core_image::name(145), Some(core_image::NAMES[0]));
        assert_eq!(core_image::name(147), Some(core_image::NAMES[2]));
        assert_eq!(core_image::name(148), None);
        assert_eq!(core_image::name(149), None);
        for (i, p) in (150..=154).enumerate() {
            assert_eq!(core_image::name(p), Some(core_image::NAMES[3 + i]));
            assert!(translate(b"MTLB", p).is_err());
        }
        assert_eq!(core_image::name(155), None);
    }
}
