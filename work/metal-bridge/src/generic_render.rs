// SPDX-License-Identifier: GPL-3.0-or-later
//! Generic AIR-to-WGSL vertex and fragment shader pair translator for arbitrary
//! Metal 2D/3D render pipelines:
//! - [[stage_in]] vertex attributes (float/half/uint/int/short/uchar, per-vertex & per-instance)
//! - vertex_id, instance_id, position, front_facing, sample_id, sample_mask, point_coord
//! - [[user(...)]] / generated(...) inter-stage varying matching with exact interpolation
//! - vertex & fragment buffers (arbitrary byte offsets via compact _boff uniform)
//! - 1D, 2D, 2D-array, 2D-MS, 3D, Cube, Cube-array, and Depth textures (sample/read/gather/query)
//! - bound samplers and constexpr static samplers (including depth comparison samplers)
//! - fragment color inputs (framebuffer fetch), discard_fragment, dfdx/dfdy/fwidth
//! - multiple render targets (MRT), frag_depth, sample_mask, and depth-only passes
//! - constant module-scope lookup tables (e.g. fullscreen vertex arrays)
//! Guest identifiers and strings never reach WGSL.
use super::*;
use crate::generic_compute::{
    ArgBinding, GenCtx, MAX_BLOCKS, MAX_INSTS, OutField, StageKind, StageOut,
};
use air::{
    abi::{
        Access, AddressMode, Builtin, CompareFunction, Coordinates, Filter, Interpolation,
        MipFilter, OutputRole, SamplerState, Sampling, Stage, UserKey,
    },
    intrinsics::{ImageDim, ImageShape, Sign},
};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Copy, Debug)]
struct TexInfo {
    shape: ImageShape,
    sample_kind: char, // 'f' | 'u' | 'i' | 'd'
}

impl Default for TexInfo {
    fn default() -> Self {
        Self {
            shape: ImageShape {
                dim: ImageDim::D2,
                array: false,
                ms: false,
                depth: false,
            },
            sample_kind: 'f',
        }
    }
}

fn tex_dim_str(shape: ImageShape) -> Result<&'static str> {
    Ok(match (shape.dim, shape.array, shape.ms) {
        (ImageDim::D1, false, false) => "1d",
        (ImageDim::D2, false, false) => "2d",
        (ImageDim::D2, true, false) => "2d-array",
        (ImageDim::D2, false, true) => "2d-ms",
        (ImageDim::D3, false, false) => "3d",
        (ImageDim::Cube, false, false) => "cube",
        (ImageDim::Cube, true, false) => "cube-array",
        _ => return Err("unsupported texture dimension"),
    })
}

fn tex_wgsl_type(info: TexInfo) -> Result<&'static str> {
    let s = info.shape;
    if s.depth {
        return Ok(match (s.dim, s.array, s.ms) {
            (ImageDim::D2, false, false) => "texture_depth_2d",
            (ImageDim::D2, true, false) => "texture_depth_2d_array",
            (ImageDim::D2, false, true) => "texture_depth_multisampled_2d",
            (ImageDim::Cube, false, false) => "texture_depth_cube",
            (ImageDim::Cube, true, false) => "texture_depth_cube_array",
            _ => return Err("unsupported depth texture dimension"),
        });
    }
    Ok(match (s.dim, s.array, s.ms, info.sample_kind) {
        (ImageDim::D1, false, false, 'f') => "texture_1d<f32>",
        (ImageDim::D1, false, false, 'u') => "texture_1d<u32>",
        (ImageDim::D1, false, false, 'i') => "texture_1d<i32>",
        (ImageDim::D2, false, false, 'f') => "texture_2d<f32>",
        (ImageDim::D2, false, false, 'u') => "texture_2d<u32>",
        (ImageDim::D2, false, false, 'i') => "texture_2d<i32>",
        (ImageDim::D2, true, false, 'f') => "texture_2d_array<f32>",
        (ImageDim::D2, true, false, 'u') => "texture_2d_array<u32>",
        (ImageDim::D2, true, false, 'i') => "texture_2d_array<i32>",
        (ImageDim::D2, false, true, 'f') => "texture_multisampled_2d<f32>",
        (ImageDim::D2, false, true, 'u') => "texture_multisampled_2d<u32>",
        (ImageDim::D2, false, true, 'i') => "texture_multisampled_2d<i32>",
        (ImageDim::D3, false, false, 'f') => "texture_3d<f32>",
        (ImageDim::D3, false, false, 'u') => "texture_3d<u32>",
        (ImageDim::D3, false, false, 'i') => "texture_3d<i32>",
        (ImageDim::Cube, false, false, 'f') => "texture_cube<f32>",
        (ImageDim::Cube, false, false, 'u') => "texture_cube<u32>",
        (ImageDim::Cube, false, false, 'i') => "texture_cube<i32>",
        (ImageDim::Cube, true, false, 'f') => "texture_cube_array<f32>",
        (ImageDim::Cube, true, false, 'u') => "texture_cube_array<u32>",
        (ImageDim::Cube, true, false, 'i') => "texture_cube_array<i32>",
        _ => return Err("unsupported texture type"),
    })
}

fn infer_tex_from_type_name(name: Option<&str>) -> TexInfo {
    let Some(n) = name else {
        return TexInfo::default();
    };
    let depth = n.starts_with("depth");
    let array = n.contains("_array");
    let ms = n.contains("_ms");
    let dim = if n.starts_with("texturecube") || n.starts_with("depthcube") {
        ImageDim::Cube
    } else if n.starts_with("texture3d") {
        ImageDim::D3
    } else if n.starts_with("texture1d") {
        ImageDim::D1
    } else {
        ImageDim::D2
    };
    let sample_kind = if depth {
        'd'
    } else if n.contains("<uint") || n.contains("<ushort") || n.contains("<uchar") {
        'u'
    } else if n.contains("<int") || n.contains("<short") || n.contains("<char") {
        'i'
    } else {
        'f'
    };
    TexInfo {
        shape: ImageShape {
            dim,
            array,
            ms,
            depth,
        },
        sample_kind,
    }
}

fn scan_tex_and_sampler_usage(
    body: &Body,
    arg_map: &BTreeMap<usize, ArgBinding>,
    static_map: &BTreeMap<usize, usize>,
    tex_info: &mut BTreeMap<u32, TexInfo>,
    cmp_samplers: &mut BTreeSet<u32>,
    cmp_static: &mut BTreeSet<usize>,
    module: &Module,
) {
    for (_, inst) in body.insts.iter() {
        let InstKind::Call(c) = &inst.kind else {
            continue;
        };
        let Callee::Air {
            op: A::Texture(t), ..
        } = &c.callee
        else {
            continue;
        };
        if let Some(Value::Arg(ta)) = c.args.first()
            && let Some(ArgBinding::ReadTex { slot }) = arg_map.get(&ta.index())
        {
            let sample_kind = if t.image.depth {
                'd'
            } else if let Some(tx) = t.texel {
                match (tx.ty.elem, tx.sign) {
                    (Elem::F32 | Elem::F16, _) => 'f',
                    (_, Some(Sign::Signed)) => 'i',
                    _ => 'u',
                }
            } else {
                tex_info.get(slot).map(|i| i.sample_kind).unwrap_or('f')
            };
            tex_info.insert(
                *slot,
                TexInfo {
                    shape: t.image,
                    sample_kind,
                },
            );
        }
        let is_cmp = matches!(
            t.op,
            TexOp::Sample { compare: true, .. }
                | TexOp::SampleGrad { compare: true, .. }
                | TexOp::Gather { compare: true, .. }
        );
        if is_cmp {
            let layout = t.layout();
            if let Some(si) = layout.index(air::intrinsics::TexRole::Sampler)
                && let Some(&sv) = c.args.get(si)
            {
                match sv {
                    Value::Arg(sa) => {
                        if let Some(ArgBinding::Sampler { slot }) = arg_map.get(&sa.index()) {
                            cmp_samplers.insert(*slot);
                        }
                    }
                    Value::Const(cid) => {
                        if let Some(cn) = module.consts().get(cid)
                            && let Const::GlobalAddr(gid) = cn.value
                            && let Some(&idx) = static_map.get(&gid.index())
                        {
                            cmp_static.insert(idx);
                        }
                    }
                    _ => {}
                }
            }
        }
    }
}

fn is_signed_msl_name(name: Option<&str>) -> bool {
    let Some(n) = name else { return false };
    n.starts_with("int") || n.starts_with("short") || n.starts_with("char")
}

fn elem_kind_and_lanes(module: &Module, tid: TypeId, msl_name: Option<&str>) -> Result<(char, u32)> {
    let (elem, lanes) = match module.types().get(tid).ok_or("type")? {
        Type::Vector { elem, len } if (2..=4).contains(len) => {
            (module.types().get(*elem).ok_or("elem")?, *len)
        }
        other => (other, 1),
    };
    let kind = match elem {
        Type::Float | Type::Half => 'f',
        Type::Int(1 | 8 | 16 | 32 | 64) => {
            if is_signed_msl_name(msl_name) {
                'i'
            } else {
                'u'
            }
        }
        _ => return Err("unsupported stage io type"),
    };
    Ok((kind, lanes))
}

fn wgsl_vec_type(kind: char, lanes: u32) -> &'static str {
    match (kind, lanes) {
        ('f', 1) => "f32",
        ('f', 2) => "vec2f",
        ('f', 3) => "vec3f",
        ('f', 4) => "vec4f",
        ('i', 1) => "i32",
        ('i', 2) => "vec2i",
        ('i', 3) => "vec3i",
        ('i', 4) => "vec4i",
        (_, 1) => "u32",
        (_, 2) => "vec2u",
        (_, 3) => "vec3u",
        _ => "vec4u",
    }
}

fn interp_attr(interp: Interpolation, is_int: bool) -> &'static str {
    if is_int {
        return "@interpolate(flat) ";
    }
    match interp {
        Interpolation::Flat => "@interpolate(flat) ",
        Interpolation::Smooth {
            sampling,
            perspective,
        } => match (perspective, sampling) {
            (true, Sampling::Center) => "",
            (true, Sampling::Centroid) => "@interpolate(perspective,centroid) ",
            (true, Sampling::Sample) => "@interpolate(perspective,sample) ",
            (false, Sampling::Center) => "@interpolate(linear,center) ",
            (false, Sampling::Centroid) => "@interpolate(linear,centroid) ",
            (false, Sampling::Sample) => "@interpolate(linear,sample) ",
            (true, Sampling::Interpolant) => "",
            (false, Sampling::Interpolant) => "@interpolate(linear,center) ",
        },
    }
}

fn sampler_addr(m: AddressMode) -> &'static str {
    match m {
        AddressMode::Repeat => "repeat",
        AddressMode::MirroredRepeat => "mirror-repeat",
        AddressMode::ClampToEdge | AddressMode::ClampToZero | AddressMode::ClampToBorder => {
            "clamp-to-edge"
        }
    }
}

fn sampler_filter(f: Filter) -> &'static str {
    match f {
        Filter::Nearest => "nearest",
        Filter::Linear | Filter::Bicubic => "linear",
    }
}

fn sampler_mip(m: MipFilter) -> &'static str {
    match m {
        MipFilter::Linear => "linear",
        MipFilter::None | MipFilter::Nearest => "nearest",
    }
}

fn sampler_cmp(c: CompareFunction) -> Option<&'static str> {
    match c {
        CompareFunction::Less => Some("less"),
        CompareFunction::LessEqual => Some("less-equal"),
        CompareFunction::Greater => Some("greater"),
        CompareFunction::GreaterEqual => Some("greater-equal"),
        CompareFunction::Equal => Some("equal"),
        CompareFunction::NotEqual => Some("not-equal"),
        CompareFunction::Always => Some("always"),
        CompareFunction::Never | CompareFunction::None => None,
    }
}

fn static_sampler_json(binding: u32, s: &SamplerState, force_cmp: bool) -> String {
    let cmp = sampler_cmp(s.compare).or(if force_cmp { Some("less") } else { None });
    let cmp_s = match cmp {
        Some(c) => format!("\"{c}\""),
        None => "null".to_string(),
    };
    let norm = matches!(s.coordinates, Coordinates::Normalized);
    format!(
        "{{\"b\":{binding},\"u\":\"{}\",\"v\":\"{}\",\"w\":\"{}\",\"min\":\"{}\",\"mag\":\"{}\",\"mip\":\"{}\",\"cmp\":{cmp_s},\"norm\":{norm}}}",
        sampler_addr(s.address_s),
        sampler_addr(s.address_t),
        sampler_addr(s.address_r),
        sampler_filter(s.min_filter),
        sampler_filter(s.mag_filter),
        sampler_mip(s.mip_filter),
    )
}

fn decode_entry(
    lib_bytes: &[u8],
    entry_name: &str,
    params: &[u8],
    meter: &mut Meter,
) -> Result<air::Entry> {
    if lib_bytes.len() > MAX_LIBRARY {
        return Err("library size");
    }
    if entry_name.is_empty() || entry_name.len() > 256 {
        return Err("render entry name");
    }
    let consts = constants(params)?;
    let Library::Metallib(lib) = parse(lib_bytes).map_err(|_| "container")? else {
        return Err("not metallib");
    };
    let f = lib
        .functions
        .iter()
        .find(|f| f.name == entry_name)
        .ok_or("entry")?;
    let code = air::decode(f.bitcode, meter).map_err(|_| "AIR")?;
    air::specialize(
        code,
        &air::SpecRequest {
            entry: f.name.to_string(),
            constants: consts,
            ..Default::default()
        },
        meter,
    )
    .map_err(|_| "specialize")
}

fn collect_tex_color_insts(module: &Module, body: &Body) -> BTreeSet<usize> {
    let mut set = BTreeSet::new();
    for (id, inst) in body.insts.iter() {
        if let InstKind::Call(c) = &inst.kind
            && let Callee::Air {
                op: A::Texture(t), ..
            } = &c.callee
            && matches!(
                t.op,
                TexOp::Read | TexOp::Sample { .. } | TexOp::SampleGrad { .. } | TexOp::Gather { .. }
            )
            && matches!(module.types().get(inst.ty), Some(Type::Struct { .. }))
        {
            set.insert(id.index());
        }
    }
    set
}

fn field_ty_of_return(module: &Module, func: FuncId, field: u32) -> Result<TypeId> {
    let f = module.func(func).ok_or("func")?;
    let Type::Function { ret, .. } = module.types().get(f.ty).ok_or("fn ty")? else {
        return Err("fn ty");
    };
    match module.types().get(*ret).ok_or("ret ty")? {
        Type::Struct { fields, .. } => fields.get(field as usize).copied().ok_or("ret field"),
        _ if field == 0 => Ok(*ret),
        _ => Err("ret field"),
    }
}

fn collect_used_args_and_globals(
    body: &Body,
    module: &Module,
) -> (BTreeSet<usize>, BTreeSet<usize>) {
    let mut used_args = BTreeSet::new();
    let mut used_globals = BTreeSet::new();
    let visit_const = |cid: ConstId, used_globals: &mut BTreeSet<usize>| {
        let mut stack = vec![cid];
        while let Some(cur) = stack.pop() {
            if let Some(c) = module.consts().get(cur) {
                match &c.value {
                    Const::GlobalAddr(gid) => {
                        used_globals.insert(gid.index());
                    }
                    other => {
                        for &ch in other.children() {
                            stack.push(ch);
                        }
                    }
                }
            }
        }
    };
    let mut visit_val = |v: Value| match v {
        Value::Arg(a) => {
            used_args.insert(a.index());
        }
        Value::Const(cid) => visit_const(cid, &mut used_globals),
        Value::Inst(_) => {}
    };
    for (_, inst) in body.insts.iter() {
        match &inst.kind {
            InstKind::BinOp { a, b, .. }
            | InstKind::ICmp { a, b, .. }
            | InstKind::FCmp { a, b, .. }
            | InstKind::ShuffleVector { a, b, .. } => {
                visit_val(*a);
                visit_val(*b);
            }
            InstKind::FNeg { v, .. }
            | InstKind::Cast { v, .. }
            | InstKind::Freeze(v) => visit_val(*v),
            InstKind::Select { c, t, f, .. } => {
                visit_val(*c);
                visit_val(*t);
                visit_val(*f);
            }
            InstKind::Alloca { count, .. } => visit_val(*count),
            InstKind::Load { ptr, .. } => visit_val(*ptr),
            InstKind::Store { val, ptr, .. } => {
                visit_val(*val);
                visit_val(*ptr);
            }
            InstKind::AtomicRmw { ptr, val, .. } => {
                visit_val(*ptr);
                visit_val(*val);
            }
            InstKind::CmpXchg { ptr, cmp, new, .. } => {
                visit_val(*ptr);
                visit_val(*cmp);
                visit_val(*new);
            }
            InstKind::Gep { base, indices, .. } => {
                visit_val(*base);
                for &idx in indices {
                    visit_val(idx);
                }
            }
            InstKind::ExtractElement { vec, idx } => {
                visit_val(*vec);
                visit_val(*idx);
            }
            InstKind::InsertElement { vec, elt, idx } => {
                visit_val(*vec);
                visit_val(*elt);
                visit_val(*idx);
            }
            InstKind::ExtractValue { agg, .. } => visit_val(*agg),
            InstKind::InsertValue { agg, val, .. } => {
                visit_val(*agg);
                visit_val(*val);
            }
            InstKind::Phi { incoming, .. } => {
                for &(v, _) in incoming {
                    visit_val(v);
                }
            }
            InstKind::Call(c) => {
                for &a in &c.args {
                    visit_val(a);
                }
            }
            InstKind::CondBr { c, .. } => visit_val(*c),
            InstKind::Switch { v, .. } => visit_val(*v),
            InstKind::Ret(Some(v)) => visit_val(*v),
            InstKind::Ret(None) | InstKind::Br { .. } | InstKind::Fence(_) | InstKind::Unreachable => {}
        }
    }
    (used_args, used_globals)
}

pub(super) fn compile_generic_render(
    vs_lib: &[u8],
    vs_name: &str,
    vs_params: &[u8],
    fs_lib: &[u8],
    fs_name: &str,
    fs_params: &[u8],
) -> Result<String> {
    let mut meter = Meter::new(&Budget::with_deadline(None));
    let vs = decode_entry(vs_lib, vs_name, vs_params, &mut meter)?;
    if !matches!(vs.ep.stage, Stage::Vertex { patch: None }) {
        return Err("not vertex function");
    }
    let fs = if fs_name.is_empty() {
        None
    } else {
        let e = decode_entry(fs_lib, fs_name, fs_params, &mut meter)?;
        if !matches!(e.ep.stage, Stage::Fragment { .. }) {
            return Err("not fragment function");
        }
        Some(e)
    };
    lower_render_pair(&vs, fs.as_ref(), &mut meter)
}

pub(super) fn lower_render_pair(
    vs: &air::Entry,
    fs: Option<&air::Entry>,
    meter: &mut Meter,
) -> Result<String> {
    let vs_layout = TypeLayouts::new(&vs.layout, vs.module.types(), meter).map_err(|_| "layout")?;
    let vs_body = vs
        .module
        .func(vs.func)
        .and_then(|f| f.body.as_ref())
        .ok_or("vs body")?;
    if vs_body.insts.len() > MAX_INSTS || vs_body.blocks.len() > MAX_BLOCKS {
        return Err("vs complexity");
    }

    // 1. Collect inter-stage varying requirements from fragment stage (if present).
    struct VaryingSpec {
        loc: u32,
        vs_field: u32,
        wgsl_kind: char, // 'f' or 'u'
        lanes: u32,
        interp: Interpolation,
    }
    let mut fs_want: BTreeMap<UserKey, Interpolation> = BTreeMap::new();
    if let Some(f) = fs {
        for p in &f.ep.params {
            if let ParamRole::FragmentInput(v) = &p.role {
                if v.interpolation.is_interpolant() {
                    return Err("unsupported interpolant");
                }
                fs_want.entry(v.key.clone()).or_insert(v.interpolation);
            }
        }
    }

    let mut vs_pos_field: Option<(u32, bool)> = None;
    let mut varyings: Vec<VaryingSpec> = Vec::new();
    let mut key_to_varying: BTreeMap<UserKey, usize> = BTreeMap::new();

    for out_b in &vs.ep.outputs {
        let fty = field_ty_of_return(&vs.module, vs.func, out_b.field)?;
        match &out_b.role {
            OutputRole::Position { invariant } => {
                vs_pos_field = Some((out_b.field, *invariant));
            }
            OutputRole::VertexOutput(ukey) => {
                if let Some(&interp) = fs_want.get(ukey) {
                    let (ek, lanes) = elem_kind_and_lanes(&vs.module, fty, None)?;
                    let wgsl_kind = if ek == 'f' { 'f' } else { 'u' };
                    let loc = varyings.len() as u32;
                    if loc >= 15 {
                        return Err("too many varyings");
                    }
                    let idx = varyings.len();
                    varyings.push(VaryingSpec {
                        loc,
                        vs_field: out_b.field,
                        wgsl_kind,
                        lanes,
                        interp,
                    });
                    key_to_varying.insert(ukey.clone(), idx);
                }
            }
            OutputRole::PointSize => {}
            _ => return Err("unsupported vs output"),
        }
    }
    let (pos_field, pos_invariant) = vs_pos_field.ok_or("vs missing position")?;

    // 2. Allocate dense @group(0) bindings across VS + FS with zero collisions.
    let mut next_binding: u32 = 0;
    let mut alloc_binding = || {
        let b = next_binding;
        next_binding += 1;
        b
    };

    // Vertex parameters
    let mut vs_arg_map: BTreeMap<usize, ArgBinding> = BTreeMap::new();
    let mut vs_bufs: BTreeMap<u32, u32> = BTreeMap::new(); // slot -> binding
    let mut vs_texs: BTreeMap<u32, (u32, TexInfo)> = BTreeMap::new();
    let mut vs_smps: BTreeMap<u32, u32> = BTreeMap::new();
    let mut vs_attrs: Vec<(u32, char, u32, String)> = Vec::new(); // (loc, kind, lanes, param_decl)
    let mut vs_attr_seen: BTreeSet<u32> = BTreeSet::new();
    let mut need_vid = false;
    let mut need_iid = false;

    let (vs_used_args, vs_used_globals) = collect_used_args_and_globals(vs_body, &vs.module);

    for p in &vs.ep.params {
        let idx = p.param as usize;
        if p.unused || !vs_used_args.contains(&idx) {
            continue;
        }
        let param_ty = vs
            .module
            .value_ty(vs.func, Value::Arg(ArgIdx::new(p.param)))
            .ok_or("vs param ty")?;
        let msl_name = p.ty.name.as_ref().map(|n| n.to_string());
        match &p.role {
            ParamRole::Buffer(b) => {
                let AbiInt::Const(slot) = b.location.index else {
                    return Err("dynamic vs buffer");
                };
                if slot >= 31 {
                    return Err("vs buffer range");
                }
                vs_bufs.entry(slot).or_insert_with(&mut alloc_binding);
                vs_arg_map.insert(idx, ArgBinding::Buffer { slot });
            }
            ParamRole::Texture(t) => {
                let AbiInt::Const(slot) = t.location.index else {
                    return Err("dynamic vs texture");
                };
                if slot >= 31 || matches!(t.access, Access::Write | Access::ReadWrite) {
                    return Err("vs texture access");
                }
                let info = infer_tex_from_type_name(msl_name.as_deref());
                vs_texs
                    .entry(slot)
                    .or_insert_with(|| (alloc_binding(), info));
                vs_arg_map.insert(idx, ArgBinding::ReadTex { slot });
            }
            ParamRole::Sampler { location } => {
                let AbiInt::Const(slot) = location.index else {
                    return Err("dynamic vs sampler");
                };
                if slot >= 16 {
                    return Err("vs sampler range");
                }
                vs_smps.entry(slot).or_insert_with(&mut alloc_binding);
                vs_arg_map.insert(idx, ArgBinding::Sampler { slot });
            }
            ParamRole::VertexInput { location } => {
                let AbiInt::Const(loc) = location.index else {
                    return Err("dynamic vertex attr");
                };
                if loc >= 31 {
                    return Err("vertex attr range");
                }
                let (kind, lanes) = elem_kind_and_lanes(&vs.module, param_ty, msl_name.as_deref())?;
                let pname = format!("_va{loc}");
                if vs_attr_seen.insert(loc) {
                    let wty = wgsl_vec_type(kind, lanes);
                    vs_attrs.push((loc, kind, lanes, format!("@location({loc}) {pname}:{wty}")));
                }
                let expr = if kind == 'i' {
                    let uty = wgsl_vec_type('u', lanes);
                    format!("bitcast<{uty}>({pname})")
                } else {
                    pname
                };
                vs_arg_map.insert(idx, ArgBinding::Builtin { expr });
            }
            ParamRole::Builtin(b) => {
                let expr = match b {
                    Builtin::VertexId => {
                        need_vid = true;
                        "_vid".to_string()
                    }
                    Builtin::InstanceId => {
                        need_iid = true;
                        "_iid".to_string()
                    }
                    Builtin::BaseVertex | Builtin::BaseInstance => "0u".to_string(),
                    _ => return Err("unsupported vs builtin"),
                };
                vs_arg_map.insert(idx, ArgBinding::Builtin { expr });
            }
            _ => return Err("unsupported vs param"),
        }
    }

    // Vertex static samplers
    let mut vs_static_map: BTreeMap<usize, usize> = BTreeMap::new();
    let mut vs_static_names: BTreeMap<usize, String> = BTreeMap::new();
    let mut vs_static_bindings: Vec<(u32, SamplerState)> = Vec::new();
    for (si, (gid, st)) in vs.static_samplers.iter().enumerate() {
        if !vs_used_globals.contains(&gid.index()) {
            continue;
        }
        let b = alloc_binding();
        let out_si = vs_static_bindings.len();
        vs_static_map.insert(gid.index(), out_si);
        vs_static_names.insert(gid.index(), format!("vsmp_s{out_si}"));
        vs_static_bindings.push((b, *st));
        let _ = si;
    }

    let mut vs_tex_info: BTreeMap<u32, TexInfo> =
        vs_texs.iter().map(|(&s, &(_, info))| (s, info)).collect();
    let mut vs_cmp_smps: BTreeSet<u32> = BTreeSet::new();
    let mut vs_cmp_static: BTreeSet<usize> = BTreeSet::new();
    scan_tex_and_sampler_usage(
        vs_body,
        &vs_arg_map,
        &vs_static_map,
        &mut vs_tex_info,
        &mut vs_cmp_smps,
        &mut vs_cmp_static,
        &vs.module,
    );

    // Fragment parameters (when fragment stage exists)
    let mut fs_arg_map: BTreeMap<usize, ArgBinding> = BTreeMap::new();
    let mut fs_bufs: BTreeMap<u32, (u32, bool)> = BTreeMap::new(); // slot -> (binding, writable)
    let mut fs_texs: BTreeMap<u32, (u32, TexInfo)> = BTreeMap::new();
    let mut fs_smps: BTreeMap<u32, u32> = BTreeMap::new();
    let mut fs_color_inputs: BTreeMap<u32, u32> = BTreeMap::new(); // color slot -> binding
    let mut fs_static_map: BTreeMap<usize, usize> = BTreeMap::new();
    let mut fs_static_names: BTreeMap<usize, String> = BTreeMap::new();
    let mut fs_static_bindings: Vec<(u32, SamplerState)> = Vec::new();
    let mut fs_tex_info: BTreeMap<u32, TexInfo> = BTreeMap::new();
    let mut fs_cmp_smps: BTreeSet<u32> = BTreeSet::new();
    let mut fs_cmp_static: BTreeSet<usize> = BTreeSet::new();
    let mut fs_need_pos = false;
    let mut fs_need_front = false;
    let mut fs_need_sample = false;
    let mut fs_need_smask = false;
    let mut fs_colors_meta: Vec<(u32, char, u32)> = Vec::new();
    let mut fs_writes_depth = false;
    let mut fs_has_discard = false;

    if let Some(f) = fs {
        let fbody = f
            .module
            .func(f.func)
            .and_then(|fn_| fn_.body.as_ref())
            .ok_or("fs body")?;
        if fbody.insts.len() > MAX_INSTS || fbody.blocks.len() > MAX_BLOCKS {
            return Err("fs complexity");
        }
        for (_, inst) in fbody.insts.iter() {
            if let InstKind::Call(c) = &inst.kind
                && matches!(c.callee, Callee::Air { op: A::Fragment(Fragment::Discard), .. })
            {
                fs_has_discard = true;
            }
        }
        let (fs_used_args, fs_used_globals) = collect_used_args_and_globals(fbody, &f.module);
        for p in &f.ep.params {
            let idx = p.param as usize;
            if p.unused || !fs_used_args.contains(&idx) {
                continue;
            }
            let param_ty = f
                .module
                .value_ty(f.func, Value::Arg(ArgIdx::new(p.param)))
                .ok_or("fs param ty")?;
            let msl_name = p.ty.name.as_ref().map(|n| n.to_string());
            match &p.role {
                ParamRole::Buffer(b) => {
                    let AbiInt::Const(slot) = b.location.index else {
                        return Err("dynamic fs buffer");
                    };
                    if slot >= 31 {
                        return Err("fs buffer range");
                    }
                    let writable = matches!(b.access, Access::Write | Access::ReadWrite);
                    let entry = fs_bufs
                        .entry(slot)
                        .or_insert_with(|| (alloc_binding(), false));
                    entry.1 |= writable;
                    fs_arg_map.insert(idx, ArgBinding::Buffer { slot });
                }
                ParamRole::Texture(t) => {
                    let AbiInt::Const(slot) = t.location.index else {
                        return Err("dynamic fs texture");
                    };
                    if slot >= 31 || matches!(t.access, Access::Write | Access::ReadWrite) {
                        return Err("fs texture access");
                    }
                    let info = infer_tex_from_type_name(msl_name.as_deref());
                    fs_texs
                        .entry(slot)
                        .or_insert_with(|| (alloc_binding(), info));
                    fs_arg_map.insert(idx, ArgBinding::ReadTex { slot });
                }
                ParamRole::Sampler { location } => {
                    let AbiInt::Const(slot) = location.index else {
                        return Err("dynamic fs sampler");
                    };
                    if slot >= 16 {
                        return Err("fs sampler range");
                    }
                    fs_smps.entry(slot).or_insert_with(&mut alloc_binding);
                    fs_arg_map.insert(idx, ArgBinding::Sampler { slot });
                }
                ParamRole::FragmentInput(v) => {
                    let (fk, flanes) = elem_kind_and_lanes(&f.module, param_ty, None)?;
                    let expr = if let Some(&vidx) = key_to_varying.get(&v.key) {
                        let spec = &varyings[vidx];
                        let base = format!("_fin.v{}", spec.loc);
                        if spec.lanes == flanes {
                            base
                        } else if flanes < spec.lanes {
                            let sw = ["x", "xy", "xyz"][flanes as usize - 1];
                            format!("{base}.{sw}")
                        } else {
                            let zero = if spec.wgsl_kind == 'f' { "0.0" } else { "0u" };
                            let ctor = wgsl_vec_type(spec.wgsl_kind, flanes);
                            let mut parts = vec![base];
                            for _ in spec.lanes..flanes {
                                parts.push(zero.to_string());
                            }
                            format!("{ctor}({})", parts.join(","))
                        }
                    } else {
                        // Fragment input not written by vertex shader: zero-initialized.
                        let ctor = wgsl_vec_type(if fk == 'f' { 'f' } else { 'u' }, flanes);
                        format!("{ctor}()")
                    };
                    fs_arg_map.insert(idx, ArgBinding::Builtin { expr });
                }
                ParamRole::ColorInput {
                    index: AbiInt::Const(att),
                    ..
                } => {
                    if *att >= 8 {
                        return Err("color input range");
                    }
                    fs_need_pos = true;
                    fs_color_inputs.entry(*att).or_insert_with(&mut alloc_binding);
                    let (_, lanes) = elem_kind_and_lanes(&f.module, param_ty, None)?;
                    let raw = format!("textureLoad(fcol{att},vec2i(_fin._pos.xy),0)");
                    let expr = match lanes {
                        1 => format!("{raw}.x"),
                        2 => format!("{raw}.xy"),
                        3 => format!("{raw}.xyz"),
                        _ => raw,
                    };
                    fs_arg_map.insert(idx, ArgBinding::Builtin { expr });
                }
                ParamRole::Builtin(b) => {
                    let (_, lanes) = elem_kind_and_lanes(&f.module, param_ty, None).unwrap_or(('f', 1));
                    let expr = match b {
                        Builtin::Position(_) => {
                            fs_need_pos = true;
                            match lanes {
                                1 => "_fin._pos.x".to_string(),
                                2 => "_fin._pos.xy".to_string(),
                                3 => "_fin._pos.xyz".to_string(),
                                _ => "_fin._pos".to_string(),
                            }
                        }
                        Builtin::FrontFacing => {
                            fs_need_front = true;
                            "_ffront".to_string()
                        }
                        Builtin::SampleId => {
                            fs_need_sample = true;
                            "_fsample".to_string()
                        }
                        Builtin::SampleMaskIn => {
                            fs_need_smask = true;
                            "_fmask".to_string()
                        }
                        Builtin::PointCoord => "vec2f(0.5,0.5)".to_string(),
                        _ => return Err("unsupported fs builtin"),
                    };
                    fs_arg_map.insert(idx, ArgBinding::Builtin { expr });
                }
                _ => return Err("unsupported fs param"),
            }
        }
        for (si, (gid, st)) in f.static_samplers.iter().enumerate() {
            if !fs_used_globals.contains(&gid.index()) {
                continue;
            }
            let b = alloc_binding();
            let out_si = fs_static_bindings.len();
            fs_static_map.insert(gid.index(), out_si);
            fs_static_names.insert(gid.index(), format!("fsmp_s{out_si}"));
            fs_static_bindings.push((b, *st));
            let _ = si;
        }
        fs_tex_info = fs_texs.iter().map(|(&s, &(_, info))| (s, info)).collect();
        scan_tex_and_sampler_usage(
            fbody,
            &fs_arg_map,
            &fs_static_map,
            &mut fs_tex_info,
            &mut fs_cmp_smps,
            &mut fs_cmp_static,
            &f.module,
        );
    }

    // 3. Allocate optional _boff uniform buffer for non-256B-aligned Metal buffer offsets.
    let mut vs_buf_base_off: BTreeMap<u32, String> = BTreeMap::new();
    let mut fs_buf_base_off: BTreeMap<u32, String> = BTreeMap::new();
    let total_bufs = vs_bufs.len() + fs_bufs.len();
    let boff_binding: Option<u32> = if total_bufs > 0 {
        Some(alloc_binding())
    } else {
        None
    };
    let swiz = ["x", "y", "z", "w"];
    let mut boff_idx: usize = 0;
    for &slot in vs_bufs.keys() {
        vs_buf_base_off.insert(slot, format!("_boff[{}u].{}", boff_idx / 4, swiz[boff_idx % 4]));
        boff_idx += 1;
    }
    for &slot in fs_bufs.keys() {
        fs_buf_base_off.insert(slot, format!("_boff[{}u].{}", boff_idx / 4, swiz[boff_idx % 4]));
        boff_idx += 1;
    }

    // 4. Construct VS GenCtx, resolve pointers, scan accesses (reject writable VS storage!).
    let mut vs_fields = vec![OutField {
        field_idx: pos_field,
        member_name: "_pos".to_string(),
        cast_kind: "f",
        target_lanes: 4,
    }];
    for v in &varyings {
        vs_fields.push(OutField {
            field_idx: v.vs_field,
            member_name: format!("v{}", v.loc),
            cast_kind: if v.wgsl_kind == 'f' { "f" } else { "u" },
            target_lanes: v.lanes,
        });
    }
    let mut vs_ctx = GenCtx {
        module: &vs.module,
        func: vs.func,
        layout: vs_layout,
        stage: StageKind::Vertex,
        uniform_cfg: vs_body.blocks.len() == 1,
        buf_prefix: "vbuf",
        tex_prefix: "vtex",
        smp_prefix: "vsmp",
        glob_prefix: "vg",
        arg_map: vs_arg_map,
        ptrs: vec![None; vs_body.insts.len()],
        stack_elem_bytes: BTreeMap::new(),
        writable_bufs: vs_bufs.keys().map(|&s| (s, false)).collect(),
        atomic_bufs: BTreeSet::new(),
        atomic_tgs: BTreeSet::new(),
        tex_color_insts: collect_tex_color_insts(&vs.module, vs_body),
        buf_base_off: vs_buf_base_off,
        static_samplers: vs_static_names,
        used_globals: BTreeSet::new(),
        stage_out: StageOut::Struct {
            struct_name: "VsOut".to_string(),
            fields: vs_fields,
        },
    };
    vs_ctx.resolve_pointers(vs_body)?;
    vs_ctx.scan_accesses(vs_body);
    if vs_ctx.writable_bufs.values().any(|&w| w) || !vs_ctx.atomic_bufs.is_empty() {
        return Err("writable vertex storage buffer");
    }

    // 5. Construct FS GenCtx (if fragment stage exists).
    let mut fs_out_decls: Vec<String> = Vec::new();
    let mut fs_stage_out = StageOut::Void;
    let mut fs_ctx_opt: Option<(GenCtx<'_>, &Body)> = None;
    if let Some(f) = fs {
        let f_layout = TypeLayouts::new(&f.layout, f.module.types(), meter).map_err(|_| "fs layout")?;
        let fbody = f
            .module
            .func(f.func)
            .and_then(|fn_| fn_.body.as_ref())
            .ok_or("fs body")?;
        let mut fs_fields: Vec<OutField> = Vec::new();
        for out_b in &f.ep.outputs {
            let fty = field_ty_of_return(&f.module, f.func, out_b.field)?;
            let msl_name = out_b.ty.name.as_ref().map(|n| n.to_string());
            match &out_b.role {
                OutputRole::RenderTarget {
                    attachment: AbiInt::Const(att),
                    index: 0,
                    ..
                } => {
                    if *att >= 8 {
                        return Err("color attachment range");
                    }
                    let (ek, _lanes) = elem_kind_and_lanes(&f.module, fty, msl_name.as_deref())?;
                    let wty = wgsl_vec_type(ek, 4);
                    let mname = format!("c{att}");
                    fs_out_decls.push(format!("@location({att}) {mname}:{wty},"));
                    fs_colors_meta.push((*att, ek, 4));
                    fs_fields.push(OutField {
                        field_idx: out_b.field,
                        member_name: mname,
                        cast_kind: match ek {
                            'f' => "f",
                            'i' => "i",
                            _ => "u",
                        },
                        target_lanes: 4,
                    });
                }
                OutputRole::Depth(_) => {
                    fs_writes_depth = true;
                    fs_out_decls.push("@builtin(frag_depth) _depth:f32,".to_string());
                    fs_fields.push(OutField {
                        field_idx: out_b.field,
                        member_name: "_depth".to_string(),
                        cast_kind: "f",
                        target_lanes: 1,
                    });
                }
                OutputRole::SampleMask => {
                    fs_out_decls.push("@builtin(sample_mask) _smask:u32,".to_string());
                    fs_fields.push(OutField {
                        field_idx: out_b.field,
                        member_name: "_smask".to_string(),
                        cast_kind: "u",
                        target_lanes: 1,
                    });
                }
                _ => return Err("unsupported fs output"),
            }
        }
        if !fs_fields.is_empty() {
            fs_stage_out = StageOut::Struct {
                struct_name: "FsOut".to_string(),
                fields: fs_fields,
            };
        }
        let mut fctx = GenCtx {
            module: &f.module,
            func: f.func,
            layout: f_layout,
            stage: StageKind::Fragment,
            uniform_cfg: fbody.blocks.len() == 1,
            buf_prefix: "fbuf",
            tex_prefix: "ftex",
            smp_prefix: "fsmp",
            glob_prefix: "fg",
            arg_map: fs_arg_map,
            ptrs: vec![None; fbody.insts.len()],
            stack_elem_bytes: BTreeMap::new(),
            writable_bufs: fs_bufs.iter().map(|(&s, &(_, w))| (s, w)).collect(),
            atomic_bufs: BTreeSet::new(),
            atomic_tgs: BTreeSet::new(),
            tex_color_insts: collect_tex_color_insts(&f.module, fbody),
            buf_base_off: fs_buf_base_off,
            static_samplers: fs_static_names,
            used_globals: BTreeSet::new(),
            stage_out: fs_stage_out.clone(),
        };
        fctx.resolve_pointers(fbody)?;
        fctx.scan_accesses(fbody);
        fs_ctx_opt = Some((fctx, fbody));
    }

    // 6. Emit //META JSON header (zero guest identifiers!).
    let vb_json: Vec<String> = vs_bufs
        .iter()
        .map(|(&s, &b)| format!("[{s},{b}]"))
        .collect();
    let mut vt_json: Vec<String> = Vec::new();
    for (&s, &(b, _)) in &vs_texs {
        let info = vs_tex_info.get(&s).copied().unwrap_or_default();
        vt_json.push(format!(
            "[{s},{b},\"{}\",\"{}\"]",
            tex_dim_str(info.shape)?,
            info.sample_kind
        ));
    }
    let vs_json: Vec<String> = vs_smps
        .iter()
        .map(|(&s, &b)| format!("[{s},{b},{}]", if vs_cmp_smps.contains(&s) { 1 } else { 0 }))
        .collect();
    let vss_json: Vec<String> = vs_static_bindings
        .iter()
        .enumerate()
        .map(|(si, (b, st))| static_sampler_json(*b, st, vs_cmp_static.contains(&si)))
        .collect();

    let fb_json: Vec<String> = fs_bufs
        .iter()
        .map(|(&s, &(b, _))| {
            let rw = fs_ctx_opt
                .as_ref()
                .and_then(|(c, _)| c.writable_bufs.get(&s).copied())
                .unwrap_or(false);
            format!("[{s},{b},{}]", if rw { 1 } else { 0 })
        })
        .collect();
    let mut ft_json: Vec<String> = Vec::new();
    for (&s, &(b, _)) in &fs_texs {
        let info = fs_tex_info.get(&s).copied().unwrap_or_default();
        ft_json.push(format!(
            "[{s},{b},\"{}\",\"{}\"]",
            tex_dim_str(info.shape)?,
            info.sample_kind
        ));
    }
    let fs_json: Vec<String> = fs_smps
        .iter()
        .map(|(&s, &b)| format!("[{s},{b},{}]", if fs_cmp_smps.contains(&s) { 1 } else { 0 }))
        .collect();
    let fss_json: Vec<String> = fs_static_bindings
        .iter()
        .enumerate()
        .map(|(si, (b, st))| static_sampler_json(*b, st, fs_cmp_static.contains(&si)))
        .collect();
    let fc_json: Vec<String> = fs_color_inputs
        .iter()
        .map(|(&att, &b)| format!("[{att},{b}]"))
        .collect();
    let attrs_json: Vec<String> = vs_attrs
        .iter()
        .map(|(loc, k, l, _)| format!("[{loc},\"{k}\",{l}]"))
        .collect();
    let colors_json: Vec<String> = fs_colors_meta
        .iter()
        .map(|(att, k, l)| format!("[{att},\"{k}\",{l}]"))
        .collect();
    let boff_json = match boff_binding {
        Some(b) => format!("{b}"),
        None => "null".to_string(),
    };

    let mut out = format!(
        "//META {{\"vb\":[{}],\"vt\":[{}],\"vs\":[{}],\"vss\":[{}],\"fb\":[{}],\"ft\":[{}],\"fs\":[{}],\"fss\":[{}],\"fc\":[{}],\"attrs\":[{}],\"colors\":[{}],\"boff\":{boff_json},\"depth\":{},\"discard\":{}}}\n",
        vb_json.join(","),
        vt_json.join(","),
        vs_json.join(","),
        vss_json.join(","),
        fb_json.join(","),
        ft_json.join(","),
        fs_json.join(","),
        fss_json.join(","),
        fc_json.join(","),
        attrs_json.join(","),
        colors_json.join(","),
        if fs_writes_depth { "true" } else { "false" },
        if fs_has_discard { "true" } else { "false" },
    );

    // 7. Emit WGSL resource declarations.
    if let Some(b) = boff_binding {
        let vecs = total_bufs.div_ceil(4);
        writeln!(out, "@group(0) @binding({b}) var<uniform> _boff:array<vec4u,{vecs}>;").unwrap();
    }
    for (&slot, &b) in &vs_bufs {
        writeln!(out, "@group(0) @binding({b}) var<storage,read> vbuf{slot}:array<u32>;").unwrap();
    }
    for (&slot, &(b, _)) in &vs_texs {
        let info = vs_tex_info.get(&slot).copied().unwrap_or_default();
        writeln!(
            out,
            "@group(0) @binding({b}) var vtex{slot}:{};",
            tex_wgsl_type(info)?
        )
        .unwrap();
    }
    for (&slot, &b) in &vs_smps {
        let st = if vs_cmp_smps.contains(&slot) {
            "sampler_comparison"
        } else {
            "sampler"
        };
        writeln!(out, "@group(0) @binding({b}) var vsmp{slot}:{st};").unwrap();
    }
    for (si, (b, st)) in vs_static_bindings.iter().enumerate() {
        let sty = if vs_cmp_static.contains(&si) || sampler_cmp(st.compare).is_some() {
            "sampler_comparison"
        } else {
            "sampler"
        };
        writeln!(out, "@group(0) @binding({b}) var vsmp_s{si}:{sty};").unwrap();
    }

    if let Some((ref fctx, _)) = fs_ctx_opt {
        for (&slot, &(b, _)) in &fs_bufs {
            if fctx.atomic_bufs.contains(&slot) {
                writeln!(
                    out,
                    "@group(0) @binding({b}) var<storage,read_write> fbuf{slot}:array<atomic<u32>>;"
                )
                .unwrap();
            } else {
                let rw = fctx.writable_bufs.get(&slot).copied().unwrap_or(false);
                let mode = if rw { "read_write" } else { "read" };
                writeln!(
                    out,
                    "@group(0) @binding({b}) var<storage,{mode}> fbuf{slot}:array<u32>;"
                )
                .unwrap();
            }
        }
        for (&slot, &(b, _)) in &fs_texs {
            let info = fs_tex_info.get(&slot).copied().unwrap_or_default();
            writeln!(
                out,
                "@group(0) @binding({b}) var ftex{slot}:{};",
                tex_wgsl_type(info)?
            )
            .unwrap();
        }
        for (&slot, &b) in &fs_smps {
            let st = if fs_cmp_smps.contains(&slot) {
                "sampler_comparison"
            } else {
                "sampler"
            };
            writeln!(out, "@group(0) @binding({b}) var fsmp{slot}:{st};").unwrap();
        }
        for (si, (b, st)) in fs_static_bindings.iter().enumerate() {
            let sty = if fs_cmp_static.contains(&si) || sampler_cmp(st.compare).is_some() {
                "sampler_comparison"
            } else {
                "sampler"
            };
            writeln!(out, "@group(0) @binding({b}) var fsmp_s{si}:{sty};").unwrap();
        }
        for (&att, &b) in &fs_color_inputs {
            writeln!(out, "@group(0) @binding({b}) var fcol{att}:texture_2d<f32>;").unwrap();
        }
    }

    // Emit constant global arrays used by VS / FS.
    vs_ctx.emit_globals(&mut out)?;
    if let Some((ref fctx, _)) = fs_ctx_opt {
        fctx.emit_globals(&mut out)?;
    }

    // 8. Emit VsOut struct + @vertex fn vs(...)
    writeln!(out, "struct VsOut {{").unwrap();
    writeln!(
        out,
        "  @builtin(position) {}_pos:vec4f,",
        if pos_invariant { "@invariant " } else { "" }
    )
    .unwrap();
    for v in &varyings {
        let wty = wgsl_vec_type(v.wgsl_kind, v.lanes);
        let iattr = interp_attr(v.interp, v.wgsl_kind != 'f');
        writeln!(out, "  @location({}) {iattr}v{}:{wty},", v.loc, v.loc).unwrap();
    }
    writeln!(out, "}}").unwrap();

    let mut vs_params_decl: Vec<String> = Vec::new();
    if need_vid {
        vs_params_decl.push("@builtin(vertex_index) _vid:u32".to_string());
    }
    if need_iid {
        vs_params_decl.push("@builtin(instance_index) _iid:u32".to_string());
    }
    for (_, _, _, decl) in &vs_attrs {
        vs_params_decl.push(decl.clone());
    }
    writeln!(out, "@vertex fn vs({})->VsOut {{", vs_params_decl.join(",")).unwrap();
    vs_ctx.emit_body(vs_body, &mut out)?;
    writeln!(out, "}}").unwrap();

    // 9. Emit FsOut struct (if any) + @fragment fn fs(...)
    if let Some((mut fctx, fbody)) = fs_ctx_opt {
        let has_fs_out = !fs_out_decls.is_empty();
        if has_fs_out {
            writeln!(out, "struct FsOut {{").unwrap();
            for d in &fs_out_decls {
                writeln!(out, "  {d}").unwrap();
            }
            writeln!(out, "}}").unwrap();
        }
        let mut fs_params_decl: Vec<String> = Vec::new();
        if fs_need_pos || !varyings.is_empty() {
            fs_params_decl.push("_fin:VsOut".to_string());
        }
        if fs_need_front {
            fs_params_decl.push("@builtin(front_facing) _ffront:bool".to_string());
        }
        if fs_need_sample {
            fs_params_decl.push("@builtin(sample_index) _fsample:u32".to_string());
        }
        if fs_need_smask {
            fs_params_decl.push("@builtin(sample_mask) _fmask:u32".to_string());
        }
        let ret_s = if has_fs_out { "->FsOut" } else { "" };
        writeln!(
            out,
            "@fragment fn fs({}){ret_s} {{",
            fs_params_decl.join(",")
        )
        .unwrap();
        fctx.emit_body(fbody, &mut out)?;
        writeln!(out, "}}").unwrap();
    }

    if out.len() > MAX_SOURCE {
        return Err("render wgsl size");
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn compile_msl(msl: &str, tag: &str) -> Option<Vec<u8>> {
        use std::process::Command;
        let check = Command::new("xcrun")
            .args(["-sdk", "macosx", "-find", "metal"])
            .output();
        if !matches!(check, Ok(ref o) if o.status.success()) {
            return None;
        }
        let dir = std::env::temp_dir().join(format!("tabphone-v11-gr-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("s.metal");
        let air = dir.join("s.air");
        let lib = dir.join("s.metallib");
        std::fs::write(&src, msl).unwrap();
        let st1 = Command::new("xcrun")
            .args(["-sdk", "macosx", "metal", "-c"])
            .arg(&src)
            .arg("-o")
            .arg(&air)
            .status()
            .unwrap();
        assert!(st1.success(), "xcrun metal -c failed for {tag}");
        let st2 = Command::new("xcrun")
            .args(["-sdk", "macosx", "metallib"])
            .arg(&air)
            .arg("-o")
            .arg(&lib)
            .status()
            .unwrap();
        assert!(st2.success(), "xcrun metallib failed for {tag}");
        let bytes = std::fs::read(&lib).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        Some(bytes)
    }

    #[test]
    fn lowers_3d_instanced_lit_textured_discard_pair_via_real_metallib() {
        let msl = r#"
#include <metal_stdlib>
using namespace metal;

struct VertexIn {
    float3 position [[attribute(0)]];
    float3 normal [[attribute(1)]];
    float2 uv [[attribute(2)]];
    float3 instOffset [[attribute(3)]];
};

struct FrameUniforms {
    float4x4 viewProj;
    float3 lightDir;
    float alphaCutoff;
};

struct VertexOut {
    float4 position [[position]];
    float3 normal;
    float2 uv;
    uint instId [[flat]];
};

vertex VertexOut mesh_vs(
    VertexIn in [[stage_in]],
    constant FrameUniforms& u [[buffer(1)]],
    uint iid [[instance_id]])
{
    VertexOut o;
    float3 wp = in.position + in.instOffset;
    o.position = u.viewProj * float4(wp, 1.0f);
    o.normal = normalize(in.normal);
    o.uv = in.uv;
    o.instId = iid;
    return o;
}

fragment float4 mesh_fs(
    VertexOut in [[stage_in]],
    constant FrameUniforms& u [[buffer(0)]],
    texture2d<float> albedo [[texture(0)]],
    bool front [[front_facing]])
{
    constexpr sampler s(mag_filter::linear, min_filter::linear, address::repeat);
    float4 tex = albedo.sample(s, in.uv);
    if (tex.a < u.alphaCutoff) {
        discard_fragment();
    }
    float3 n = front ? normalize(in.normal) : -normalize(in.normal);
    float ndl = max(dot(n, normalize(u.lightDir)), 0.1f);
    float tint = (in.instId & 1u) ? 1.0f : 0.85f;
    return float4(tex.rgb * ndl * tint, tex.a);
}
"#;
        let Some(bytes) = compile_msl(msl, "mesh3d") else {
            return;
        };
        let wgsl = compile_generic_render(&bytes, "mesh_vs", &[], &bytes, "mesh_fs", &[])
            .expect("3D instanced lit textured discard pair must lower");
        assert!(wgsl.starts_with("//META "));
        assert!(wgsl.contains("@vertex fn vs("));
        assert!(wgsl.contains("@fragment fn fs("));
        assert!(wgsl.contains("@builtin(instance_index) _iid:u32"));
        assert!(wgsl.contains("@builtin(front_facing) _ffront:bool"));
        assert!(wgsl.contains("@interpolate(flat)"));
        assert!(wgsl.contains("discard;"));
        assert!(wgsl.contains("var ftex0:texture_2d<f32>;"));
        assert!(wgsl.contains("var fsmp_s0:sampler;"));
        assert!(!wgsl.contains("mesh_vs"));
        assert!(!wgsl.contains("mesh_fs"));
        assert!(!wgsl.contains("FrameUniforms"));
    }

    #[test]
    fn lowers_cube_3d_array_shadow_mrt_and_const_table_via_real_metallib() {
        let msl = r#"
#include <metal_stdlib>
using namespace metal;

constant float2 kTri[3] = {
    float2(-1.0f, -1.0f),
    float2( 3.0f, -1.0f),
    float2(-1.0f,  3.0f)
};

struct VsOut {
    float4 pos [[position]];
    float2 uv;
};

struct MrtOut {
    float4 albedo [[color(0)]];
    float4 extra  [[color(1)]];
};

vertex VsOut full_vs(uint vid [[vertex_id]]) {
    VsOut o;
    float2 p = kTri[vid % 3u];
    o.pos = float4(p, 0.0f, 1.0f);
    o.uv = p * 0.5f + 0.5f;
    return o;
}

fragment MrtOut multi_fs(
    VsOut in [[stage_in]],
    texturecube<float> env [[texture(0)]],
    texture3d<float> vol [[texture(1)]],
    texture2d_array<float> arr [[texture(2)]],
    depth2d<float> shadow [[texture(3)]],
    sampler lin [[sampler(0)]],
    sampler cmpSmp [[sampler(1)]])
{
    float3 dir = normalize(float3(in.uv * 2.0f - 1.0f, 1.0f));
    float4 e = env.sample(lin, dir);
    float4 v = vol.sample(lin, float3(in.uv, 0.5f));
    float4 a = arr.sample(lin, in.uv, 1u);
    float sh = shadow.sample_compare(cmpSmp, in.uv, 0.5f);
    MrtOut out;
    out.albedo = float4((e.rgb + v.rgb) * sh, 1.0f);
    out.extra = a;
    return out;
}
"#;
        let Some(bytes) = compile_msl(msl, "mrt3d") else {
            return;
        };
        let wgsl = compile_generic_render(&bytes, "full_vs", &[], &bytes, "multi_fs", &[])
            .expect("cube + 3d + 2d_array + depth shadow + MRT + const table must lower");
        assert!(wgsl.contains("var<private> vg"));
        assert!(wgsl.contains("var ftex0:texture_cube<f32>;"));
        assert!(wgsl.contains("var ftex1:texture_3d<f32>;"));
        assert!(wgsl.contains("var ftex2:texture_2d_array<f32>;"));
        assert!(wgsl.contains("var ftex3:texture_depth_2d;"));
        assert!(wgsl.contains("var fsmp1:sampler_comparison;"));
        assert!(wgsl.contains("textureSampleCompareLevel(ftex3,fsmp1,"));
        assert!(wgsl.contains("@location(0) c0:vec4f,"));
        assert!(wgsl.contains("@location(1) c1:vec4f,"));
        assert!(!wgsl.contains("kTri"));
        assert!(!wgsl.contains("MrtOut"));
    }
}
