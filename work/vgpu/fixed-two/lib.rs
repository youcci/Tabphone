// SPDX-License-Identifier: GPL-3.0-or-later
//! Translate a constrained, read-only Metal vertex and fragment ABI to a WebGPU function.
//! Guest identifiers, strings and arbitrary pointer arithmetic never reach WGSL.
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

const ENTRIES: [&str; 7] = [
    "glass_background_r_lpf",
    "glass_background_minimal_lpf",
    "glass_background_cr_lpf",
    "glass_background_c_lpf",
    "variable_blur_vert_lpf",
    "fixed_vert_lph_spc",
    "fixed_frag_lph_cph",
];
pub fn translate(bytes: &[u8], profile: usize) -> Result<String> {
    specialized(bytes, profile, &[]).map(|(code, _)| code)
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

fn specialized(bytes: &[u8], profile: usize, params: &[u8]) -> Result<(String, bool)> {
    // Profiles 0..4 use reconstructed backdrops, 4..9 bind the guest's
    // glass inputs, and 9 and 10 specialize the fixed-function color pair.
    let direct = profile >= 4;
    let fixed = matches!(profile, 9 | 10);
    let entry = match profile {
        0..=4 => profile,
        5..=8 => profile - 5,
        9 | 10 if !params.is_empty() => profile - 4,
        _ => return Err("profile"),
    };
    let constants = constants(params)?;
    let name = *ENTRIES.get(entry).ok_or("profile")?;
    if bytes.len() > MAX_LIBRARY {
        return Err("library size");
    }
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
    let e = air::specialize(
        code,
        &air::SpecRequest {
            entry: f.name.to_string(),
            constants,
            ..Default::default()
        },
        &mut meter,
    )
    .map_err(|_| "specialize")?;
    let vertex = matches!(profile, 4 | 9);
    let textured = fixed && e.ep.params.iter().any(|p| p.param == 6);
    if fixed {
        check_fixed(&e, vertex, textured)?;
    } else if vertex {
        check_vertex(&e)?;
    } else {
        check_abi(&e)?;
    }
    let layout = TypeLayouts::new(&e.layout, e.module.types(), &mut meter).map_err(|_| "layout")?;
    let b = e
        .module
        .func(e.func)
        .and_then(|f| f.body.as_ref())
        .ok_or("body")?;
    if b.insts.len() > 1024 || b.blocks.len() > 128 {
        return Err("complexity");
    }
    Shader {
        e: &e,
        vertex,
        direct,
        fixed,
        textured,
        layout,
        addresses: vec![None; b.insts.len()],
    }
    .emit(b)
    .map(|code| (code, textured))
}

fn check_fixed(e: &air::Entry, vertex: bool, textured: bool) -> Result<()> {
    use ParamRole::*;
    use air::abi::{Interpolation, OutputRole, Sampling, Stage};
    let outputs = &e.ep.outputs;
    if vertex {
        let color_slot = if textured { 2 } else { 1 };
        if textured
            && outputs.get(1).is_none_or(|o| {
                o.field != 8
                    || o.name
                        .as_ref()
                        .is_none_or(|n| n.to_string() != "texcoord0A_lin")
            })
        {
            return Err("fixed vertex coordinate");
        }
        if !matches!(e.ep.stage, Stage::Vertex { patch: None })
            || outputs.len() != color_slot + 1
            || outputs[0].field != 0
            || !matches!(outputs[0].role, OutputRole::Position { .. })
            || outputs[color_slot].field != 12
            || outputs[color_slot]
                .name
                .as_ref()
                .is_none_or(|n| n.to_string() != "color_lin")
            || e.ep.params.len() != 4 + color_slot
        {
            return Err("fixed vertex outputs");
        }
        for (i, p) in e.ep.params.iter().enumerate() {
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
            || outputs[0].field != 0
            || !matches!(
                outputs[0].role,
                OutputRole::RenderTarget {
                    attachment: AbiInt::Const(0),
                    index: 0,
                    raster_order_group: None
                }
            )
        {
            return Err("fixed attachments");
        }
        let mut color = false;
        let mut sampled = 0;
        for p in &e.ep.params {
            match (&p.role, p.param) {
                (FragmentInput(v), 10)
                    if matches!(
                        v.interpolation,
                        Interpolation::Smooth {
                            sampling: Sampling::Center,
                            perspective: false
                        }
                    ) && p
                        .name
                        .as_ref()
                        .is_some_and(|n| n.to_string() == "color_lin") =>
                {
                    color = true
                }
                (FragmentInput(v), 6)
                    if matches!(
                        v.interpolation,
                        Interpolation::Smooth {
                            sampling: Sampling::Center,
                            perspective: false
                        }
                    ) && p
                        .name
                        .as_ref()
                        .is_some_and(|n| n.to_string() == "texcoord0A_lin") =>
                {
                    sampled |= 1
                }
                (Buffer(b), 15) if b.location.index == AbiInt::Const(2) => sampled |= 2,
                (Texture(t), 23) if t.location.index == AbiInt::Const(3) => sampled |= 4,
                (Sampler { location }, 39) if location.index == AbiInt::Const(0) => sampled |= 8,
                (Builtin(_), 0 | 11) | (Buffer(_), 14) => {}
                _ => return Err("fixed fragment binding"),
            }
        }
        if !color || sampled != if textured { 15 } else { 0 } {
            return Err("fixed varying");
        }
    }
    Ok(())
}

fn check_vertex(e: &air::Entry) -> Result<()> {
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
        if o.name
            .as_ref()
            .is_none_or(|n| n.to_string() != ["position", "texcoord0", "texcoord1"][i])
        {
            return Err("varying");
        }
    }
    Ok(())
}
fn check_abi(e: &air::Entry) -> Result<()> {
    use ParamRole::*;
    if !matches!(e.ep.stage, air::abi::Stage::Fragment { .. }) {
        return Err("stage");
    }
    if e.ep.params.len() != 8 {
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
            "texture2d<float, sample>",
            "texture2d<float, sample>",
            "GlassBackgroundUniforms",
            "GlassBackgroundUniformsExt",
            "float",
        ];
        if p.name.as_ref().is_none_or(|n| n.to_string() != names[i])
            || p.ty.name.as_ref().is_none_or(|t| t.to_string() != types[i])
        {
            return Err("argument type");
        }
        let ok = match (&p.role, i) {
            (Builtin(_), 0) | (FragmentInput(_), 1 | 2) => true,
            (Texture(t), 3 | 4) => t.location.index == AbiInt::Const(i as u32),
            (Buffer(b), 5..=7) => {
                b.location.index == AbiInt::Const([1, 9, 6][i - 5])
                    && p.ty.size == Some([320, 28, 4][i - 5])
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
    vertex: bool,
    direct: bool,
    fixed: bool,
    textured: bool,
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
                    && ((self.vertex && matches!(a.index(), 0 | 2 | 3 | 4))
                        || (!self.vertex
                            && (a.index() == 10 || (self.textured && a.index() == 6)))) =>
            {
                Ok(format!("a{}", a.index()))
            }
            Value::Arg(_) if self.fixed => Err("fixed argument"),
            Value::Arg(a) if a.index() < 3 => Ok(format!("a{}", a.index())),
            Value::Const(id) => self.literal(id, 0),
            Value::Inst(i) => Ok(format!("v{}", i.index())),
            _ => Err("argument"),
        }
    }
    fn addr(&self, v: Value) -> Result<Address> {
        match v {
            Value::Arg(a) if self.fixed && self.vertex && a.index() == 5 => Ok(Address {
                base: 368,
                end: 432,
            }),
            Value::Arg(a) if self.textured && self.vertex && a.index() == 6 => Ok(Address {
                base: 432,
                end: 448,
            }),
            Value::Arg(a) if self.textured && !self.vertex && a.index() == 15 => {
                Ok(Address { base: 0, end: 4 })
            }
            Value::Arg(_) if self.fixed => Err("fixed address"),
            Value::Arg(a) if self.vertex && a.index() == 3 => Ok(Address {
                base: 368,
                end: 432,
            }),
            Value::Arg(a) if self.vertex && a.index() == 4 => Ok(Address {
                base: 432,
                end: 464,
            }),
            Value::Arg(a) if !self.vertex && (5..=7).contains(&a.index()) => {
                let (base, end) = [(0, 320), (320, 348), (352, 356)][a.index() - 5];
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
            Type::Half => 2,
            Type::Float | Type::Int(32) => 4,
            _ => return Err("buffer type"),
        };
        if base % size != 0 || base + size * n as usize > end {
            return Err("buffer bounds");
        }
        let mut parts = vec![];
        for i in 0..n as usize {
            let p = base + size * i;
            let w = format!("metalData[{}][{}]", p / 16, p % 16 / 4);
            parts.push(match s {
                Type::Half => format!("unpack2x16float({w})[{}]", p % 4 / 2),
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
    fn call(&self, c: &Call) -> Result<String> {
        let Callee::Air { op, .. } = &c.callee else {
            return Err("indirect call");
        };
        let fun = match op {
            A::BoolReduce(r) if c.args.len() == 1 => {
                if r.all {
                    "all"
                } else {
                    "any"
                }
            }
            A::Texture(t)
                if self.textured
                    && matches!(
                        t.op,
                        TexOp::Sample {
                            compare: false,
                            lod: LodMode::Bias,
                            offset: true
                        }
                    ) =>
            {
                let [tex, Value::Arg(sampler), uv, _, offset, _, bias, _, _] = &*c.args else {
                    return Err("fixed sample");
                };
                let incoming = |value: Value| -> Option<usize> {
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
                };
                if incoming(*tex) != Some(23)
                    || sampler.index() != 39
                    || incoming(*uv) != Some(6)
                    || self.index(*offset)? != 0
                {
                    return Err("texture source");
                }
                // The selected UV comes directly from a linear varying. Its
                // derivatives are taken in uniform control flow at entry.
                let lod = self.val(*bias)?;
                return Ok(format!(
                    "quantizeToF16(textureSampleGrad(sourceTexture,imageSampler,{},dx*exp2({lod}),dy*exp2({lod})))",
                    self.val(*uv)?
                ));
            }
            A::Math(m) => match m.f {
                M::FMax => "max",
                M::FMin => "min",
                M::Dot => "dot",
                M::Saturate => "saturate",
                M::Fma => "fma",
                M::Sqrt => "sqrt",
                M::Log2 => "log2",
                M::Fabs => "abs",
                M::Mix => "mix",
                M::Clamp => "clamp",
                _ => return Err("math"),
            },
            A::Derivative(d) if d.op == DerivativeOp::Fwidth && c.args.len() == 1 => {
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
                    (Elem::F32, Elem::I32, NumKind::Unsigned) => format!("f32({v})"),
                    (Elem::F32, Elem::I32, NumKind::Signed) => format!("f32(bitcast<i32>({v}))"),
                    (Elem::I1, Elem::F32, NumKind::Float) => format!("(u32({v}) & 1u) != 0u"),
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

    fn emit(mut self, b: &Body) -> Result<String> {
        use InstKind as I;
        // Each block is visited at most once in topological order. Branches
        // set the next block and phis read the incoming edge, even at joins.
        let mut code = if self.fixed && self.vertex {
            String::from(
                "fn airVertex(a0:vec4f,a2:vec2f,a3:vec2f,a4:vec4f)->AirVertex {\nvar pc=0u;var prev=0u;\n",
            )
        } else if self.textured {
            String::from(
                "fn airTextured(a10:vec4f,a6:vec2f)->vec4f {\nlet dx=dpdx(a6);let dy=dpdy(a6);var pc=0u;var prev=0u;\n",
            )
        } else if self.fixed {
            String::from("fn airColor(a10:vec4f)->vec4f {\nvar pc=0u;var prev=0u;\n")
        } else if self.vertex {
            String::from(
                "fn airVertex(a0:vec4f,a1:vec2f,a2:vec2f)->AirVertex {\nvar pc=0u;var prev=0u;\n",
            )
        } else {
            String::from(
                "fn airGlass(a0:vec4f,a1:vec2f,a2:vec2f,plateIndex:u32,footprint:f32)->vec4f {\nvar pc=0u;var prev=0u;\n",
            )
        };
        for (id, inst) in b.insts.iter() {
            let ty = match self.ty(inst.ty)? {
                Type::Void | Type::Ptr { .. } => continue,
                Type::Struct { .. }
                    if self.vertex && matches!(&inst.kind, I::InsertValue { .. }) =>
                {
                    "AirVertex".to_string()
                }
                Type::Struct { .. }
                    if self.fixed && matches!(&inst.kind, I::InsertValue { .. }) =>
                {
                    "vec4f".to_string()
                }
                Type::Struct { .. } if matches!(&inst.kind, I::Call(_)) => "vec4f".to_string(),
                _ => self.name(inst.ty)?,
            };
            writeln!(code, "var v{}:{ty};", id.index()).unwrap();
        }
        for block in order(b)? {
            let idx = block.index();
            writeln!(code, "if (pc=={idx}u) {{").unwrap();
            for id in b.blocks.get(block).ok_or("block")?.inst_ids() {
                let inst = b.insts.get(id).ok_or("instruction")?;
                let dst = format!("v{}", id.index());
                let val = |v: &Value| self.val(*v);
                let bin =
                    |op: &str, a: &Value, b: &Value| Ok(format!("({} {op} {})", val(a)?, val(b)?));
                let expr = match &inst.kind {
                    I::Br { dest, .. } => format!("prev={idx}u; pc={}u", dest.index()),
                    I::CondBr { c, t, f, .. } => format!(
                        "prev={idx}u; pc=select({}u,{}u,{})",
                        f.index(),
                        t.index(),
                        val(c)?
                    ),
                    I::Ret(Some(v)) => format!("return {}", val(v)?),
                    I::Phi { .. }
                        if self.textured && matches!(self.ty(inst.ty)?, Type::Ptr { .. }) =>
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
                            let active = match field {
                                0 => "position",
                                8 if self.textured => "uv",
                                12 => "color",
                                _ => continue,
                            };
                            writeln!(code, "{dst}.{active}={};", val(part)?).unwrap();
                        } else {
                            let value = if field == 0 { val(part)? } else { val(agg)? };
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
                        let field = ["position", "uv", "sdf"]
                            .get(indices[0] as usize)
                            .ok_or("vertex field")?;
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
                            ([i], 4) => self.index(*i)?,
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
                    I::Load { ptr, .. } => self.load(inst.ty, *ptr)?,
                    I::BinOp { op, a, b, .. } => bin(
                        match op {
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
                    I::FCmp { pred, a, b, .. } => bin(
                        match pred {
                            FloatPredicate::Olt => "<",
                            FloatPredicate::Ogt => ">",
                            FloatPredicate::Oeq => "==",
                            _ => return Err("pred"),
                        },
                        a,
                        b,
                    )?,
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
                    I::Call(c) => self.call(c)?,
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
        }
        code.push_str(if self.vertex {
            "return AirVertex();\n}\n"
        } else {
            "return vec4f(0);\n}\n"
        });
        Ok(code)
    }
}

fn order(b: &Body) -> Result<Vec<BlockId>> {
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
            InstKind::CondBr { t, f, .. } => next.extend([*t, *f]),
            InstKind::Ret(Some(_)) => {}
            _ => return Err("control flow"),
        }
        for dest in next {
            degree[dest.index()] += 1;
        }
    }
    let mut order = vec![];
    for _ in 0..degree.len() {
        let i = degree.iter().position(|d| *d == 0).ok_or("loop")?;
        degree[i] = -1;
        order.push(BlockId::new(i as u32));
        for dest in &edges[i] {
            degree[dest.index()] -= 1;
        }
    }
    Ok(order)
}

// Each browser worker owns its own instance, with no imported memory or
// host callbacks. Pointers stay valid until the next call that mutates them.
static INPUT: Mutex<Vec<u8>> = Mutex::new(Vec::new());
static OUTPUT: Mutex<(String, bool)> = Mutex::new((String::new(), false));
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
pub extern "C" fn compile(profile: usize) -> i32 {
    compile_with_constants(profile, 0)
}
#[unsafe(no_mangle)]
pub extern "C" fn compile_with_constants(profile: usize, constant_len: usize) -> i32 {
    let mut out = OUTPUT.lock().unwrap();
    let input = INPUT.lock().unwrap();
    if constant_len > input.len() {
        *out = (String::new(), false);
        return 0;
    }
    let (library, params) = input.split_at(input.len() - constant_len);
    match specialized(library, profile, params) {
        Ok(s) => {
            *out = s;
            out.0.len() as i32
        }
        Err(e) => {
            *out = (e.to_string(), false);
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
    OUTPUT.lock().unwrap().1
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
        assert_eq!(order(&b).unwrap(), [BlockId::new(0), left, right, join]);
    }
    #[test]
    fn rejects_back_edges() {
        let b = graph(vec![InstKind::Br {
            dest: BlockId::new(0),
            hints: None,
        }]);
        assert_eq!(order(&b), Err("loop"));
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
    fn rejects_bad_libraries() {
        assert!(reserve(0).is_null());
        assert!(reserve(MAX_LIBRARY + 1).is_null());
        for bytes in [&b"MTLB"[..], &[0; 256], &[0xca, 0xfe, 0xba, 0xbe]] {
            assert!(translate(bytes, 0).is_err());
        }
        assert_eq!(translate(&[], 9), Err("profile"));
    }
}
