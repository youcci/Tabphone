// SPDX-License-Identifier: GPL-3.0-or-later
//! Generic AIR-to-WGSL compute kernel translator for arbitrary Metal compute
//! pipelines (buffers, storage/sampled 2D textures, samplers, threadgroup
//! shared memory, barriers, 32-bit atomics, sub-32-bit/half/aggregate memory
//! accesses, loops, and standard AIR/LLVM math/conversion/texture ops).
//! Guest identifiers and strings are never emitted into WGSL.
use super::*;
use air::{
    abi::{Access, Builtin, Stage},
    intrinsics::{
        AccessKind, AtomicOp, AtomicSpace, ImageDim, ImageShape, LlvmFloatOp, LlvmIntOp,
        LlvmIntrinsic, NumKind, PackDir, PackFormat, Sign, TexRole,
    },
};
use std::collections::{BTreeMap, BTreeSet};

pub(super) const MAX_INSTS: usize = 8192;
pub(super) const MAX_BLOCKS: usize = 512;
const MAX_AGG_BYTES: usize = 256;
pub(super) const MAX_GLOBAL_BYTES: usize = 16384;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum StageKind {
    Compute,
    Vertex,
    Fragment,
}

#[derive(Clone, Debug)]
pub(super) enum BasePtr {
    Buffer(u32),
    Threadgroup(u32),
    Stack(usize),
    Agg(usize),
    Global(usize),
}

#[derive(Clone, Debug)]
pub(super) struct PtrAddr {
    pub(super) base: BasePtr,
    pub(super) byte_off: String,
}

#[derive(Clone, Debug)]
pub(super) enum ArgBinding {
    Buffer { slot: u32 },
    Threadgroup { slot: u32 },
    ReadTex { slot: u32 },
    WriteTex { slot: u32 },
    Sampler { slot: u32 },
    Builtin { expr: String },
}

#[derive(Clone, Debug)]
pub(super) struct OutField {
    pub(super) field_idx: u32,
    pub(super) member_name: String,
    pub(super) cast_kind: &'static str,
    pub(super) target_lanes: u32,
}

#[derive(Clone, Debug)]
pub(super) enum StageOut {
    Void,
    Struct {
        struct_name: String,
        fields: Vec<OutField>,
    },
}

pub(super) fn compile_generic(
    lib_bytes: &[u8],
    entry_name: &str,
    params: &[u8],
) -> Result<String> {
    if lib_bytes.len() > MAX_LIBRARY {
        return Err("library size");
    }
    if entry_name.is_empty() || entry_name.len() > 256 {
        return Err("compute entry name");
    }
    let constants = constants(params)?;
    let Library::Metallib(lib) = parse(lib_bytes).map_err(|_| "container")? else {
        return Err("not metallib");
    };
    let f = lib
        .functions
        .iter()
        .find(|f| f.name == entry_name)
        .ok_or("entry")?;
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
    lower_entry(&e, &mut meter)
}

pub(super) fn lower_entry(e: &air::Entry, meter: &mut Meter) -> Result<String> {
    lower_parts(&e.module, e.func, &e.ep, &e.layout, meter)
}

fn lower_parts(
    module: &Module,
    func: FuncId,
    ep: &air::abi::EntryPoint,
    data_layout: &DataLayout,
    meter: &mut Meter,
) -> Result<String> {
    if !matches!(ep.stage, Stage::Kernel { .. }) || !ep.outputs.is_empty() {
        return Err("not compute kernel");
    }
    let layout = TypeLayouts::new(data_layout, module.types(), meter).map_err(|_| "layout")?;
    let body = module
        .func(func)
        .and_then(|f| f.body.as_ref())
        .ok_or("body")?;
    if body.insts.len() > MAX_INSTS || body.blocks.len() > MAX_BLOCKS {
        return Err("compute complexity");
    }

    let mut arg_map: BTreeMap<usize, ArgBinding> = BTreeMap::new();
    let mut buffers: BTreeMap<u32, bool> = BTreeMap::new();
    let mut tg_slots: Vec<u32> = Vec::new();
    let mut read_tex: Vec<u32> = Vec::new();
    let mut write_tex: Vec<u32> = Vec::new();
    let mut samplers: Vec<u32> = Vec::new();

    for p in &ep.params {
        let idx = p.param as usize;
        let param_ty = module.value_ty(func, Value::Arg(ArgIdx::new(p.param)));
        match &p.role {
            ParamRole::Buffer(b) => {
                let AbiInt::Const(slot) = b.location.index else {
                    return Err("dynamic buffer slot");
                };
                if slot >= 31 {
                    return Err("buffer slot range");
                }
                let writable = matches!(b.access, Access::Write | Access::ReadWrite);
                let prev = buffers.entry(slot).or_insert(false);
                *prev |= writable;
                arg_map.insert(idx, ArgBinding::Buffer { slot });
            }
            ParamRole::Threadgroup(b) => {
                let AbiInt::Const(slot) = b.location.index else {
                    return Err("dynamic threadgroup slot");
                };
                if slot >= 16 {
                    return Err("threadgroup slot range");
                }
                if !tg_slots.contains(&slot) {
                    tg_slots.push(slot);
                }
                arg_map.insert(idx, ArgBinding::Threadgroup { slot });
            }
            ParamRole::Texture(t) => {
                let AbiInt::Const(slot) = t.location.index else {
                    return Err("dynamic texture slot");
                };
                if slot >= 31 {
                    return Err("texture slot range");
                }
                if matches!(t.access, Access::Write) {
                    if !write_tex.contains(&slot) {
                        write_tex.push(slot);
                    }
                    arg_map.insert(idx, ArgBinding::WriteTex { slot });
                } else {
                    if !read_tex.contains(&slot) {
                        read_tex.push(slot);
                    }
                    arg_map.insert(idx, ArgBinding::ReadTex { slot });
                }
            }
            ParamRole::Sampler { location } => {
                let AbiInt::Const(slot) = location.index else {
                    return Err("dynamic sampler slot");
                };
                if slot >= 16 {
                    return Err("sampler slot range");
                }
                if !samplers.contains(&slot) {
                    samplers.push(slot);
                }
                arg_map.insert(idx, ArgBinding::Sampler { slot });
            }
            ParamRole::Builtin(b) => {
                let lanes = param_ty
                    .and_then(|tid| module.types().get(tid))
                    .map(|ty| match ty {
                        Type::Vector { len, .. } => *len,
                        _ => 1,
                    })
                    .unwrap_or(1);
                let vec_expr = |src: &str, l: u32| match l {
                    1 => format!("{src}.x"),
                    2 => format!("{src}.xy"),
                    3 => src.to_string(),
                    _ => format!("vec4u({src},0u)"),
                };
                let expr = match b {
                    Builtin::ThreadPositionInGrid => vec_expr("gid", lanes),
                    Builtin::ThreadPositionInThreadgroup => vec_expr("lid", lanes),
                    Builtin::ThreadgroupPositionInGrid => vec_expr("wid", lanes),
                    Builtin::ThreadsPerThreadgroup | Builtin::DispatchThreadsPerThreadgroup => {
                        vec_expr("vec3u(__WG_X__u,__WG_Y__u,__WG_Z__u)", lanes)
                    }
                    Builtin::ThreadsPerGrid => vec_expr("metalGrid.xyz", lanes),
                    Builtin::ThreadgroupsPerGrid => vec_expr("nwg", lanes),
                    Builtin::ThreadIndexInThreadgroup => "lidx".to_string(),
                    _ => return Err("unsupported compute builtin"),
                };
                arg_map.insert(idx, ArgBinding::Builtin { expr });
            }
            _ => return Err("unsupported compute param role"),
        }
    }

    // Track struct-returning texture reads/samples whose ExtractValue [0] yields vec4f.
    let mut tex_color_insts: BTreeSet<usize> = BTreeSet::new();
    for (id, inst) in body.insts.iter() {
        if let InstKind::Call(c) = &inst.kind
            && let Callee::Air {
                op: A::Texture(t), ..
            } = &c.callee
            && matches!(t.op, TexOp::Read | TexOp::Sample { .. })
            && matches!(module.types().get(inst.ty), Some(Type::Struct { .. }))
        {
            tex_color_insts.insert(id.index());
        }
    }

    // Refine buffer writability and atomic storage slots by scanning all memory
    // and atomic instructions directly.
    let mut ctx = GenCtx {
        module,
        func,
        layout,
        stage: StageKind::Compute,
        uniform_cfg: body.blocks.len() == 1,
        buf_prefix: "buf",
        tex_prefix: "tex",
        smp_prefix: "smp",
        glob_prefix: "cg",
        arg_map,
        ptrs: vec![None; body.insts.len()],
        stack_elem_bytes: BTreeMap::new(),
        writable_bufs: buffers,
        atomic_bufs: BTreeSet::new(),
        atomic_tgs: BTreeSet::new(),
        tex_color_insts,
        buf_base_off: BTreeMap::new(),
        static_samplers: BTreeMap::new(),
        used_globals: BTreeSet::new(),
        stage_out: StageOut::Void,
    };

    ctx.resolve_pointers(body)?;
    ctx.scan_accesses(body);

    // Build //META reflection header line (no guest identifiers).
    let buf_json: Vec<String> = ctx
        .writable_bufs
        .iter()
        .map(|(slot, w)| format!("[{slot},{}]", if *w { 1 } else { 0 }))
        .collect();
    let rt_json: Vec<String> = read_tex.iter().map(|s| s.to_string()).collect();
    let wt_json: Vec<String> = write_tex.iter().map(|s| s.to_string()).collect();
    let sm_json: Vec<String> = samplers.iter().map(|s| s.to_string()).collect();
    let mut out = format!(
        "//META {{\"buffers\":[{}],\"readTex\":[{}],\"writeTex\":[{}],\"samplers\":[{}],\"hasTg\":{}}}\n",
        buf_json.join(","),
        rt_json.join(","),
        wt_json.join(","),
        sm_json.join(","),
        if tg_slots.is_empty() { "false" } else { "true" }
    );

    writeln!(out, "@group(0) @binding(127) var<uniform> metalGrid:vec4u;").unwrap();
    for (slot, writable) in &ctx.writable_bufs {
        if ctx.atomic_bufs.contains(slot) {
            writeln!(
                out,
                "@group(0) @binding({slot}) var<storage,read_write> buf{slot}:array<atomic<u32>>;"
            )
            .unwrap();
        } else {
            let mode = if *writable { "read_write" } else { "read" };
            writeln!(
                out,
                "@group(0) @binding({slot}) var<storage,{mode}> buf{slot}:array<u32>;"
            )
            .unwrap();
        }
    }
    for slot in &read_tex {
        writeln!(
            out,
            "@group(0) @binding({}) var tex{slot}:texture_2d<f32>;",
            32 + slot
        )
        .unwrap();
    }
    for slot in &write_tex {
        writeln!(
            out,
            "@group(0) @binding({}) var stex{slot}:texture_storage_2d<__FMT_{slot}__,write>;",
            64 + slot
        )
        .unwrap();
    }
    for slot in &samplers {
        writeln!(
            out,
            "@group(0) @binding({}) var smp{slot}:sampler;",
            96 + slot
        )
        .unwrap();
    }
    for slot in &tg_slots {
        if ctx.atomic_tgs.contains(slot) {
            writeln!(out, "var<workgroup> tg{slot}:array<atomic<u32>,4096>;").unwrap();
        } else {
            writeln!(out, "var<workgroup> tg{slot}:array<u32,4096>;").unwrap();
        }
    }
    ctx.emit_globals(&mut out)?;

    writeln!(
        out,
        "@compute @workgroup_size(__WG_X__,__WG_Y__,__WG_Z__) fn main(\
@builtin(global_invocation_id) gid:vec3u,\
@builtin(local_invocation_id) lid:vec3u,\
@builtin(workgroup_id) wid:vec3u,\
@builtin(num_workgroups) nwg:vec3u,\
@builtin(local_invocation_index) lidx:u32) {{"
    )
    .unwrap();
    // Bounds check only when non-workgroup-barrier kernel, or keep barrier-safe:
    // For kernels without barriers, early return outside metalGrid.xyz preserves exact
    // dispatchThreads semantics. Barrier kernels run full workgroups.
    let has_barrier = body.insts.iter().any(|(_, inst)| {
        matches!(
            &inst.kind,
            InstKind::Call(c)
                if matches!(c.callee, Callee::Air { op: A::Sync(_), .. })
        )
    });
    if !has_barrier {
        writeln!(out, "if(any(gid>=metalGrid.xyz)){{return;}}").unwrap();
    }

    // Declare local stack arrays for allocas and SSA value variables.
    for (id, inst) in body.insts.iter() {
        if let InstKind::Alloca { ty, count, .. } = inst.kind {
            let elem_bytes = ctx.layout.alloc_size(ty).ok_or("alloca layout")? as usize;
            let n = ctx.const_u32(count).unwrap_or(1) as usize;
            let words = (elem_bytes * n).div_ceil(4).clamp(1, 256);
            ctx.stack_elem_bytes.insert(id.index(), elem_bytes);
            writeln!(out, "var stk{}:array<u32,{words}>;", id.index()).unwrap();
            continue;
        }
        if ctx.tex_color_insts.contains(&id.index()) {
            writeln!(out, "var v{}:vec4f;", id.index()).unwrap();
            continue;
        }
        if let Some(words) = ctx.agg_words(inst.ty) {
            writeln!(out, "var v{}:array<u32,{words}>;", id.index()).unwrap();
            continue;
        }
        if let Some(ty_name) = ctx.wgsl_ty(inst.ty)? {
            writeln!(out, "var v{}:{ty_name};", id.index()).unwrap();
        }
    }

    if body.blocks.len() == 1 {
        // Straight-line single-block kernel: emit directly (uniform for workgroupBarrier).
        let blk = body.blocks.get(BlockId::new(0)).ok_or("entry block")?;
        for id in blk.inst_ids() {
            let inst = body.insts.get(id).ok_or("inst")?;
            if matches!(inst.kind, InstKind::Ret(_) | InstKind::Unreachable) {
                continue;
            }
            ctx.emit_inst(id, inst, 0, &mut out)?;
        }
    } else {
        // Check if block 0 is a non-loop prelude (no predecessor jumps back to block 0).
        let entry_is_target = body.blocks.iter().any(|(_, blk)| {
            blk.inst_ids()
                .last()
                .and_then(|id| body.insts.get(id))
                .is_some_and(|i| i.kind.successors().any(|s| s.index() == 0))
        });
        let mut start_pc = 0usize;
        if !entry_is_target {
            // Emit entry block outside the dispatch loop so entry workgroupBarriers remain
            // in provably uniform control flow under strict WGSL uniformity analysis.
            let b0 = body.blocks.get(BlockId::new(0)).ok_or("entry block")?;
            writeln!(out, "var pc=0u;var prev=0u;var guard=0u;").unwrap();
            for id in b0.inst_ids() {
                let inst = body.insts.get(id).ok_or("inst")?;
                if matches!(inst.kind, InstKind::Ret(_) | InstKind::Unreachable) {
                    writeln!(out, "return;").unwrap();
                } else {
                    ctx.emit_inst(id, inst, 0, &mut out)?;
                }
            }
            start_pc = 1;
        } else {
            writeln!(out, "var pc=0u;var prev=0u;var guard=0u;").unwrap();
        }

        // Emit structured CFG state machine supporting both DAGs and arbitrary loops.
        writeln!(out, "loop {{").unwrap();
        writeln!(out, "if(guard>=65536u){{break;}} guard+=1u;").unwrap();
        writeln!(out, "switch(pc){{").unwrap();

        for (bid, blk) in body.blocks.iter() {
            let bidx = bid.index();
            if bidx < start_pc {
                continue;
            }
            writeln!(out, "case {bidx}u: {{").unwrap();
            // Parallel PHI evaluation so cyclic PHI copies (a, b = b, a) never clobber.
            let mut phis: Vec<(InstId, &[(Value, BlockId)], String)> = Vec::new();
            for id in blk.inst_ids() {
                let inst = body.insts.get(id).ok_or("inst")?;
                if let InstKind::Phi { incoming, .. } = &inst.kind {
                    if let Some(words) = ctx.agg_words(inst.ty) {
                        phis.push((id, incoming, format!("array<u32,{words}>")));
                    } else if let Some(ty_name) = ctx.wgsl_ty(inst.ty)? {
                        phis.push((id, incoming, ty_name));
                    }
                } else {
                    break;
                }
            }
            for (pi, (_, incoming, ty_name)) in phis.iter().enumerate() {
                writeln!(out, "var _phi{pi}:{ty_name};").unwrap();
                for (i, (v, from)) in incoming.iter().enumerate() {
                    let kw = if i == 0 { "if" } else { "else if" };
                    writeln!(
                        out,
                        "{kw}(prev=={}u){{_phi{pi}={};}}",
                        from.index(),
                        ctx.val_or_agg(*v)?
                    )
                    .unwrap();
                }
            }
            for (pi, (id, _, _)) in phis.iter().enumerate() {
                writeln!(out, "v{}=_phi{pi};", id.index()).unwrap();
            }
            for id in blk.inst_ids() {
                let inst = body.insts.get(id).ok_or("inst")?;
                if matches!(inst.kind, InstKind::Phi { .. }) {
                    continue;
                }
                ctx.emit_inst(id, inst, bidx, &mut out)?;
            }
            writeln!(out, "}}").unwrap();
        }

        writeln!(out, "default: {{ break; }}").unwrap();
        writeln!(out, "}}").unwrap();
        writeln!(out, "}}").unwrap();
    }
    writeln!(out, "}}").unwrap();

    if out.len() > MAX_SOURCE {
        return Err("compute wgsl size");
    }
    Ok(out)
}

pub(super) struct GenCtx<'a> {
    pub(super) module: &'a Module,
    pub(super) func: FuncId,
    pub(super) layout: TypeLayouts,
    pub(super) stage: StageKind,
    pub(super) uniform_cfg: bool,
    pub(super) buf_prefix: &'static str,
    pub(super) tex_prefix: &'static str,
    pub(super) smp_prefix: &'static str,
    pub(super) glob_prefix: &'static str,
    pub(super) arg_map: BTreeMap<usize, ArgBinding>,
    pub(super) ptrs: Vec<Option<PtrAddr>>,
    pub(super) stack_elem_bytes: BTreeMap<usize, usize>,
    pub(super) writable_bufs: BTreeMap<u32, bool>,
    pub(super) atomic_bufs: BTreeSet<u32>,
    pub(super) atomic_tgs: BTreeSet<u32>,
    pub(super) tex_color_insts: BTreeSet<usize>,
    pub(super) buf_base_off: BTreeMap<u32, String>,
    pub(super) static_samplers: BTreeMap<usize, String>,
    pub(super) used_globals: BTreeSet<usize>,
    pub(super) stage_out: StageOut,
}

impl<'a> GenCtx<'a> {
    pub(super) fn ty(&self, t: TypeId) -> Result<&'a Type> {
        self.module.types().get(t).ok_or("type")
    }

    pub(super) fn shape(&self, t: TypeId) -> Result<(&'a Type, u32)> {
        match self.ty(t)? {
            Type::Vector { elem, len } if (2..=4).contains(len) => Ok((self.ty(*elem)?, *len)),
            other => Ok((other, 1)),
        }
    }

    pub(super) fn agg_words(&self, t: TypeId) -> Option<usize> {
        match self.module.types().get(t)? {
            Type::Struct { .. } | Type::Array { .. } => {
                let bytes = self.layout.alloc_size(t)? as usize;
                if (1..=MAX_AGG_BYTES).contains(&bytes) {
                    Some(bytes.div_ceil(4))
                } else {
                    None
                }
            }
            _ => None,
        }
    }

    pub(super) fn wgsl_ty(&self, t: TypeId) -> Result<Option<String>> {
        match self.ty(t)? {
            Type::Void | Type::Ptr { .. } | Type::Struct { .. } | Type::Array { .. } => Ok(None),
            _ => {
                let (elem, lanes) = self.shape(t)?;
                let scalar = match elem {
                    Type::Int(1) => "bool",
                    Type::Int(8 | 16 | 32 | 64) => "u32",
                    Type::Half | Type::Float => "f32",
                    _ => return Err("unsupported compute type"),
                };
                Ok(Some(match lanes {
                    1 => scalar.to_string(),
                    2..=4 => format!("vec{lanes}<{scalar}>"),
                    _ => return Err("unsupported vector width"),
                }))
            }
        }
    }

    fn u_splat(lanes: u32, lit: &str) -> String {
        if lanes == 1 {
            lit.to_string()
        } else {
            format!("vec{lanes}u({lit})")
        }
    }

    fn f_splat(lanes: u32, lit: &str) -> String {
        if lanes == 1 {
            lit.to_string()
        } else {
            format!("vec{lanes}f({lit})")
        }
    }

    fn signed_ty(lanes: u32) -> String {
        if lanes == 1 {
            "i32".to_string()
        } else {
            format!("vec{lanes}i")
        }
    }

    fn unsigned_ty(lanes: u32) -> String {
        if lanes == 1 {
            "u32".to_string()
        } else {
            format!("vec{lanes}u")
        }
    }

    fn float_ty(lanes: u32) -> String {
        if lanes == 1 {
            "f32".to_string()
        } else {
            format!("vec{lanes}f")
        }
    }

    fn const_u32(&self, v: Value) -> Option<u32> {
        let Value::Const(cid) = v else { return None };
        let c = self.module.consts().get(cid)?;
        match &c.value {
            Const::Int(val) => u32::try_from(*val).ok(),
            Const::Null | Const::Undef | Const::Poison => Some(0),
            _ => None,
        }
    }

    fn literal(&self, cid: ConstId, depth: u8) -> Result<String> {
        if depth > 8 {
            return Err("constant depth");
        }
        let c = self.module.consts().get(cid).ok_or("const")?;
        Ok(match &c.value {
            Const::Null | Const::Undef | Const::Poison => {
                if let Some(words) = self.agg_words(c.ty) {
                    return Ok(format!("array<u32,{words}>()"));
                }
                let ty = self.wgsl_ty(c.ty)?.ok_or("zero type")?;
                format!("{ty}()")
            }
            Const::Int(val) => match self.ty(c.ty)? {
                Type::Int(1) => if *val & 1 != 0 { "true" } else { "false" }.to_string(),
                Type::Int(8) => format!("{}u", (*val as u32) & 0xff),
                Type::Int(16) => format!("{}u", (*val as u32) & 0xffff),
                Type::Int(32 | 64) => format!("{}u", *val as u32),
                _ => return Err("int const"),
            },
            Const::Float(bits) => {
                let x = match self.ty(c.ty)? {
                    Type::Float => f32::from_bits(*bits as u32),
                    Type::Half => half_to_f32(*bits as u16),
                    _ => return Err("float const"),
                };
                if !x.is_finite() {
                    return Err("non-finite const");
                }
                let mut s = format!("{x:?}");
                if !s.contains('.') && !s.contains('e') && !s.contains('E') {
                    s.push_str(".0");
                }
                s
            }
            Const::Aggregate(elems) => {
                let name = self.wgsl_ty(c.ty)?.ok_or("agg type")?;
                let parts: Result<Vec<_>> = elems
                    .iter()
                    .map(|e| self.literal(*e, depth + 1))
                    .collect();
                format!("{name}({})", parts?.join(","))
            }
            _ => return Err("unsupported compute const"),
        })
    }

    fn val(&self, v: Value) -> Result<String> {
        match v {
            Value::Inst(id) => Ok(format!("v{}", id.index())),
            Value::Const(cid) => self.literal(cid, 0),
            Value::Arg(a) => match self.arg_map.get(&(a.index())) {
                Some(ArgBinding::Builtin { expr }) => Ok(expr.clone()),
                _ => Err("non-value arg"),
            },
        }
    }

    fn val_or_agg(&self, v: Value) -> Result<String> {
        match v {
            Value::Inst(id) => Ok(format!("v{}", id.index())),
            Value::Const(cid) => self.literal(cid, 0),
            Value::Arg(a) => match self.arg_map.get(&(a.index())) {
                Some(ArgBinding::Builtin { expr }) => Ok(expr.clone()),
                _ => Err("non-value arg"),
            },
        }
    }

    fn const_ptr(&self, cid: ConstId, depth: u8) -> Result<PtrAddr> {
        if depth > 8 {
            return Err("const ptr depth");
        }
        let c = self.module.consts().get(cid).ok_or("const")?;
        match &c.value {
            Const::GlobalAddr(gid) => {
                if self.static_samplers.contains_key(&gid.index()) {
                    return Err("sampler global as ptr");
                }
                let g = self.module.global(*gid).ok_or("global")?;
                if g.init.is_none() {
                    return Err("uninitialized global");
                }
                Ok(PtrAddr {
                    base: BasePtr::Global(gid.index()),
                    byte_off: "0u".to_string(),
                })
            }
            Const::Expr(ConstExpr::Cast {
                op: CastOp::Bitcast | CastOp::AddrSpaceCast,
                ops,
            }) => self.const_ptr(ops[0], depth + 1),
            Const::Expr(ConstExpr::Gep { src_ty, ops, .. }) if !ops.is_empty() => {
                let mut p = self.const_ptr(ops[0], depth + 1)?;
                let mut cur_ty = *src_ty;
                let mut extra: u32 = 0;
                for (pos, &idx_cid) in ops[1..].iter().enumerate() {
                    let k = self.const_u32(Value::Const(idx_cid)).ok_or("const gep idx")?;
                    if pos == 0 {
                        let stride = self.layout.alloc_size(cur_ty).ok_or("const gep stride")? as u32;
                        extra = extra.wrapping_add(k.wrapping_mul(stride));
                    } else {
                        match self.ty(cur_ty)? {
                            Type::Struct { fields, .. } => {
                                let offsets = self.layout.field_offsets(cur_ty).ok_or("const struct off")?;
                                extra = extra.wrapping_add(*offsets.get(k as usize).ok_or("field off")? as u32);
                                cur_ty = *fields.get(k as usize).ok_or("field ty")?;
                            }
                            Type::Array { elem, .. } | Type::Vector { elem, .. } => {
                                let stride = self.layout.alloc_size(*elem).ok_or("const elem stride")? as u32;
                                extra = extra.wrapping_add(k.wrapping_mul(stride));
                                cur_ty = *elem;
                            }
                            _ => return Err("const gep aggregate"),
                        }
                    }
                }
                if extra != 0 {
                    p.byte_off = if p.byte_off == "0u" {
                        format!("{extra}u")
                    } else {
                        format!("({}+{extra}u)", p.byte_off)
                    };
                }
                Ok(p)
            }
            _ => Err("unsupported const ptr"),
        }
    }

    pub(super) fn ptr_of(&self, v: Value) -> Result<PtrAddr> {
        match v {
            Value::Arg(a) => match self.arg_map.get(&(a.index())) {
                Some(ArgBinding::Buffer { slot, .. }) => Ok(PtrAddr {
                    base: BasePtr::Buffer(*slot),
                    byte_off: self
                        .buf_base_off
                        .get(slot)
                        .cloned()
                        .unwrap_or_else(|| "0u".to_string()),
                }),
                Some(ArgBinding::Threadgroup { slot }) => Ok(PtrAddr {
                    base: BasePtr::Threadgroup(*slot),
                    byte_off: "0u".to_string(),
                }),
                _ => Err("bad ptr arg"),
            },
            Value::Inst(id) => self
                .ptrs
                .get(id.index())
                .and_then(|p| p.clone())
                .ok_or("unresolved ptr"),
            Value::Const(cid) => self.const_ptr(cid, 0),
        }
    }

    fn note_global_ptr(&mut self, p: &PtrAddr) {
        if let BasePtr::Global(gid) = p.base {
            self.used_globals.insert(gid);
        }
    }

    fn serialize_const(&self, cid: ConstId, buf: &mut [u8], off: usize, depth: u8) -> Result<()> {
        if depth > 12 {
            return Err("global init depth");
        }
        let c = self.module.consts().get(cid).ok_or("global const")?;
        let size = self.layout.alloc_size(c.ty).ok_or("global ty size")? as usize;
        if off + size > buf.len() {
            return Err("global init bounds");
        }
        match &c.value {
            Const::Null | Const::Undef | Const::Poison => {
                buf[off..off + size].fill(0);
            }
            Const::Int(val) => {
                let bytes = val.to_le_bytes();
                let n = size.min(8);
                buf[off..off + n].copy_from_slice(&bytes[..n]);
            }
            Const::Float(bits) => match self.ty(c.ty)? {
                Type::Float => buf[off..off + 4].copy_from_slice(&(*bits as u32).to_le_bytes()),
                Type::Half => buf[off..off + 2].copy_from_slice(&(*bits as u16).to_le_bytes()),
                _ => return Err("global float ty"),
            },
            Const::Aggregate(elems) => match self.ty(c.ty)? {
                Type::Struct { .. } => {
                    let offsets = self.layout.field_offsets(c.ty).ok_or("global struct off")?;
                    for (i, &ecid) in elems.iter().enumerate() {
                        let foff = *offsets.get(i).ok_or("global field off")? as usize;
                        self.serialize_const(ecid, buf, off + foff, depth + 1)?;
                    }
                }
                Type::Array { elem, .. } | Type::Vector { elem, .. } => {
                    let stride = self.layout.alloc_size(*elem).ok_or("global elem stride")? as usize;
                    for (i, &ecid) in elems.iter().enumerate() {
                        self.serialize_const(ecid, buf, off + i * stride, depth + 1)?;
                    }
                }
                _ => return Err("global agg ty"),
            },
            _ => return Err("unsupported global init"),
        }
        Ok(())
    }

    pub(super) fn emit_globals(&self, out: &mut String) -> Result<()> {
        for &gidx in &self.used_globals {
            let gid = GlobalId::new(gidx as u32);
            let g = self.module.global(gid).ok_or("global")?;
            let init_cid = g.init.ok_or("global init")?;
            let bytes = self.layout.alloc_size(g.value_ty).ok_or("global size")? as usize;
            if bytes == 0 || bytes > MAX_GLOBAL_BYTES {
                return Err("global size limit");
            }
            let words = bytes.div_ceil(4);
            let mut raw = vec![0u8; words * 4];
            self.serialize_const(init_cid, &mut raw, 0, 0)?;
            write!(
                out,
                "var<private> {}{gidx}:array<u32,{words}>=array<u32,{words}>(",
                self.glob_prefix
            )
            .unwrap();
            for w in 0..words {
                if w > 0 {
                    out.push(',');
                }
                let v = u32::from_le_bytes(raw[w * 4..w * 4 + 4].try_into().unwrap());
                write!(out, "{v}u").unwrap();
            }
            writeln!(out, ");").unwrap();
        }
        Ok(())
    }

    pub(super) fn resolve_pointers(&mut self, body: &Body) -> Result<()> {
        for _pass in 0..8 {
            let mut changed = false;
            for (id, inst) in body.insts.iter() {
                if self.ptrs[id.index()].is_some() {
                    continue;
                }
                match &inst.kind {
                    InstKind::Alloca { .. } => {
                        self.ptrs[id.index()] = Some(PtrAddr {
                            base: BasePtr::Stack(id.index()),
                            byte_off: "0u".to_string(),
                        });
                        changed = true;
                    }
                    InstKind::Cast {
                        op: CastOp::Bitcast | CastOp::AddrSpaceCast,
                        v,
                    } if matches!(self.ty(inst.ty)?, Type::Ptr { .. }) => {
                        if let Ok(p) = self.ptr_of(*v) {
                            self.note_global_ptr(&p);
                            self.ptrs[id.index()] = Some(p);
                            changed = true;
                        }
                    }
                    InstKind::Gep {
                        src_ty,
                        base,
                        indices,
                        ..
                    } => {
                        if let Ok(mut p) = self.ptr_of(*base) {
                            self.note_global_ptr(&p);
                            let mut cur_ty = *src_ty;
                            let mut terms: Vec<String> = Vec::new();
                            if p.byte_off != "0u" {
                                terms.push(p.byte_off);
                            }
                            for (pos, idx_val) in indices.iter().enumerate() {
                                if pos == 0 {
                                    let stride = self
                                        .layout
                                        .alloc_size(cur_ty)
                                        .ok_or("gep stride")?
                                        as u32;
                                    if let Some(k) = self.const_u32(*idx_val) {
                                        if k != 0 {
                                            terms.push(format!("{}u", k.wrapping_mul(stride)));
                                        }
                                    } else {
                                        terms.push(format!("({}*{stride}u)", self.val(*idx_val)?));
                                    }
                                } else {
                                    match self.ty(cur_ty)? {
                                        Type::Struct { fields, .. } => {
                                            let fi = self
                                                .const_u32(*idx_val)
                                                .ok_or("dyn struct gep")?
                                                as usize;
                                            let offsets = self
                                                .layout
                                                .field_offsets(cur_ty)
                                                .ok_or("struct offsets")?;
                                            let off = *offsets.get(fi).ok_or("field off")? as u32;
                                            if off != 0 {
                                                terms.push(format!("{off}u"));
                                            }
                                            cur_ty = *fields.get(fi).ok_or("field ty")?;
                                        }
                                        Type::Array { elem, .. } | Type::Vector { elem, .. } => {
                                            let stride = self
                                                .layout
                                                .alloc_size(*elem)
                                                .ok_or("elem stride")?
                                                as u32;
                                            if let Some(k) = self.const_u32(*idx_val) {
                                                if k != 0 {
                                                    terms.push(format!(
                                                        "{}u",
                                                        k.wrapping_mul(stride)
                                                    ));
                                                }
                                            } else {
                                                terms.push(format!(
                                                    "({}*{stride}u)",
                                                    self.val(*idx_val)?
                                                ));
                                            }
                                            cur_ty = *elem;
                                        }
                                        _ => return Err("unsupported gep aggregate"),
                                    }
                                }
                            }
                            p.byte_off = if terms.is_empty() {
                                "0u".to_string()
                            } else {
                                format!("({})", terms.join("+"))
                            };
                            self.ptrs[id.index()] = Some(p);
                            changed = true;
                        }
                    }
                    _ => {}
                }
            }
            if !changed {
                break;
            }
        }
        Ok(())
    }

    fn mark_writable(&mut self, ptr: Value) {
        if let Ok(PtrAddr {
            base: BasePtr::Buffer(slot),
            ..
        }) = self.ptr_of(ptr)
        {
            self.writable_bufs.insert(slot, true);
        }
    }

    fn mark_atomic(&mut self, ptr: Value) {
        if let Ok(p) = self.ptr_of(ptr) {
            match p.base {
                BasePtr::Buffer(slot) => {
                    self.writable_bufs.insert(slot, true);
                    self.atomic_bufs.insert(slot);
                }
                BasePtr::Threadgroup(slot) => {
                    self.atomic_tgs.insert(slot);
                }
                BasePtr::Stack(_) | BasePtr::Agg(_) | BasePtr::Global(_) => {}
            }
        }
    }

    pub(super) fn scan_accesses(&mut self, body: &Body) {
        for (_, inst) in body.insts.iter() {
            match &inst.kind {
                InstKind::Store { ptr, atomic, .. } => {
                    self.mark_writable(*ptr);
                    if atomic.is_some() {
                        self.mark_atomic(*ptr);
                    }
                }
                InstKind::Load { ptr, atomic, .. } => {
                    if let Ok(p) = self.ptr_of(*ptr) {
                        self.note_global_ptr(&p);
                    }
                    if atomic.is_some() {
                        self.mark_atomic(*ptr);
                    }
                }
                InstKind::AtomicRmw { ptr, .. } | InstKind::CmpXchg { ptr, .. } => {
                    self.mark_atomic(*ptr);
                }
                InstKind::Call(c) => match &c.callee {
                    Callee::Air {
                        op: A::Atomic(at), ..
                    } => {
                        if at.space != AtomicSpace::Private
                            && let Some(&ptr) = c.args.first()
                        {
                            self.mark_atomic(ptr);
                        }
                    }
                    Callee::Air {
                        op: A::Coherent(ch),
                        ..
                    } => {
                        if ch.kind == AccessKind::Store
                            && let Some(&ptr) = c.args.get(1)
                        {
                            self.mark_writable(ptr);
                        }
                    }
                    Callee::Llvm {
                        op:
                            LlvmIntrinsic::Memcpy { .. }
                            | LlvmIntrinsic::Memmove { .. }
                            | LlvmIntrinsic::Memset { .. },
                        ..
                    } => {
                        if let Some(&dst) = c.args.first() {
                            self.mark_writable(dst);
                        }
                    }
                    _ => {}
                },
                _ => {}
            }
        }
    }

    fn array_name(&self, base: &BasePtr) -> String {
        match base {
            BasePtr::Buffer(s) => format!("{}{s}", self.buf_prefix),
            BasePtr::Threadgroup(s) => format!("tg{s}"),
            BasePtr::Stack(id) => format!("stk{id}"),
            BasePtr::Agg(id) => format!("v{id}"),
            BasePtr::Global(id) => format!("{}{id}", self.glob_prefix),
        }
    }

    fn is_atomic_base(&self, base: &BasePtr) -> bool {
        match base {
            BasePtr::Buffer(s) => self.atomic_bufs.contains(s),
            BasePtr::Threadgroup(s) => self.atomic_tgs.contains(s),
            BasePtr::Stack(_) | BasePtr::Agg(_) | BasePtr::Global(_) => false,
        }
    }

    fn rd_word(&self, base: &BasePtr, idx_expr: &str) -> String {
        let arr = self.array_name(base);
        if self.is_atomic_base(base) {
            format!("atomicLoad(&{arr}[{idx_expr}])")
        } else {
            format!("{arr}[{idx_expr}]")
        }
    }

    fn emit_wr_word(&self, base: &BasePtr, idx_expr: &str, val_expr: &str, out: &mut String) {
        let arr = self.array_name(base);
        if self.is_atomic_base(base) {
            writeln!(out, "atomicStore(&{arr}[{idx_expr}],{val_expr});").unwrap();
        } else {
            writeln!(out, "{arr}[{idx_expr}]={val_expr};").unwrap();
        }
    }

    fn emit_rmw_bits(
        &self,
        base: &BasePtr,
        byte_expr: &str,
        mask_u32: u32,
        bits_expr: &str,
        out: &mut String,
    ) {
        let arr = self.array_name(base);
        let align_mask = if mask_u32 == 0xffff { "2u" } else { "3u" };
        if self.is_atomic_base(base) {
            writeln!(
                out,
                "{{let _bo={byte_expr};let _wi=_bo>>2u;let _sh=(_bo&{align_mask})*8u;\
let _m={mask_u32}u<<_sh;let _ins=(({bits_expr})&{mask_u32}u)<<_sh;\
var _old=atomicLoad(&{arr}[_wi]);loop{{let _nxt=(_old&~_m)|_ins;\
let _cx=atomicCompareExchangeWeak(&{arr}[_wi],_old,_nxt);if(_cx.exchanged){{break;}}_old=_cx.old_value;}}}}"
            )
            .unwrap();
        } else {
            writeln!(
                out,
                "{{let _bo={byte_expr};let _wi=_bo>>2u;let _sh=(_bo&{align_mask})*8u;\
let _m={mask_u32}u<<_sh;{arr}[_wi]=({arr}[_wi]&~_m)|((({bits_expr})&{mask_u32}u)<<_sh);}}"
            )
            .unwrap();
        }
    }

    fn emit_load_at(&self, dst: &str, ty: TypeId, p: &PtrAddr, out: &mut String) -> Result<()> {
        let bo = &p.byte_off;
        if let Some(words) = self.agg_words(ty) {
            let bytes = self.layout.alloc_size(ty).ok_or("agg load size")? as u32;
            writeln!(
                out,
                "{{let _bo={bo};if((_bo&3u)==0u){{let _w0=_bo>>2u;\
for(var _i=0u;_i<{words}u;_i++){{{dst}[_i]={};}}}}\
else{{for(var _w=0u;_w<{words}u;_w++){{var _acc=0u;\
for(var _k=0u;_k<4u;_k++){{let _bi=_w*4u+_k;if(_bi<{bytes}u){{let _ab=_bo+_bi;\
let _bt=({}>>((_ab&3u)*8u))&255u;_acc|=_bt<<(_k*8u);}}}}{dst}[_w]=_acc;}}}}}}",
                self.rd_word(&p.base, "_w0+_i"),
                self.rd_word(&p.base, "_ab>>2u")
            )
            .unwrap();
            return Ok(());
        }
        let (elem, lanes) = self.shape(ty)?;
        match (elem, lanes) {
            (Type::Float, 1) => {
                writeln!(
                    out,
                    "{dst}=bitcast<f32>({});",
                    self.rd_word(&p.base, &format!("({bo})>>2u"))
                )
                .unwrap();
            }
            (Type::Int(32 | 64), 1) => {
                writeln!(
                    out,
                    "{dst}={};",
                    self.rd_word(&p.base, &format!("({bo})>>2u"))
                )
                .unwrap();
            }
            (Type::Int(16), 1) => {
                writeln!(
                    out,
                    "{{let _bo={bo};{dst}=({}>>((_bo&2u)*8u))&65535u;}}",
                    self.rd_word(&p.base, "_bo>>2u")
                )
                .unwrap();
            }
            (Type::Int(8), 1) => {
                writeln!(
                    out,
                    "{{let _bo={bo};{dst}=({}>>((_bo&3u)*8u))&255u;}}",
                    self.rd_word(&p.base, "_bo>>2u")
                )
                .unwrap();
            }
            (Type::Int(1), 1) => {
                writeln!(
                    out,
                    "{{let _bo={bo};{dst}=((({}>>((_bo&3u)*8u))&1u)!=0u);}}",
                    self.rd_word(&p.base, "_bo>>2u")
                )
                .unwrap();
            }
            (Type::Half, 1) => {
                writeln!(
                    out,
                    "{{let _bo={bo};let _p=unpack2x16float({});{dst}=select(_p.x,_p.y,(_bo&2u)!=0u);}}",
                    self.rd_word(&p.base, "_bo>>2u")
                )
                .unwrap();
            }
            (Type::Float, 2..=4) => {
                let parts: Vec<String> = (0..lanes)
                    .map(|i| {
                        format!(
                            "bitcast<f32>({})",
                            self.rd_word(&p.base, &format!("(({bo})>>2u)+{i}u"))
                        )
                    })
                    .collect();
                writeln!(out, "{dst}=vec{lanes}f({});", parts.join(",")).unwrap();
            }
            (Type::Int(32), 2..=4) => {
                let parts: Vec<String> = (0..lanes)
                    .map(|i| self.rd_word(&p.base, &format!("(({bo})>>2u)+{i}u")))
                    .collect();
                writeln!(out, "{dst}=vec{lanes}u({});", parts.join(",")).unwrap();
            }
            (Type::Int(64), 2..=4) => {
                let parts: Vec<String> = (0..lanes)
                    .map(|i| self.rd_word(&p.base, &format!("(({bo})>>2u)+{}u", i * 2)))
                    .collect();
                writeln!(out, "{dst}=vec{lanes}u({});", parts.join(",")).unwrap();
            }
            (Type::Half, 2..=4) => {
                writeln!(out, "{{let _bo={bo};").unwrap();
                for i in 0..lanes {
                    writeln!(
                        out,
                        "let _b{i}=_bo+{}u;let _p{i}=unpack2x16float({});let _h{i}=select(_p{i}.x,_p{i}.y,(_b{i}&2u)!=0u);",
                        i * 2,
                        self.rd_word(&p.base, &format!("_b{i}>>2u"))
                    )
                    .unwrap();
                }
                let args: Vec<String> = (0..lanes).map(|i| format!("_h{i}")).collect();
                writeln!(out, "{dst}=vec{lanes}f({});}}", args.join(",")).unwrap();
            }
            (Type::Int(16), 2..=4) => {
                writeln!(out, "{{let _bo={bo};").unwrap();
                for i in 0..lanes {
                    writeln!(
                        out,
                        "let _b{i}=_bo+{}u;let _u{i}=({}>>((_b{i}&2u)*8u))&65535u;",
                        i * 2,
                        self.rd_word(&p.base, &format!("_b{i}>>2u"))
                    )
                    .unwrap();
                }
                let args: Vec<String> = (0..lanes).map(|i| format!("_u{i}")).collect();
                writeln!(out, "{dst}=vec{lanes}u({});}}", args.join(",")).unwrap();
            }
            (Type::Int(8), 2..=4) => {
                writeln!(out, "{{let _bo={bo};").unwrap();
                for i in 0..lanes {
                    writeln!(
                        out,
                        "let _b{i}=_bo+{i}u;let _u{i}=({}>>((_b{i}&3u)*8u))&255u;",
                        self.rd_word(&p.base, &format!("_b{i}>>2u"))
                    )
                    .unwrap();
                }
                let args: Vec<String> = (0..lanes).map(|i| format!("_u{i}")).collect();
                writeln!(out, "{dst}=vec{lanes}u({});}}", args.join(",")).unwrap();
            }
            (Type::Int(1), 2..=4) => {
                writeln!(out, "{{let _bo={bo};").unwrap();
                for i in 0..lanes {
                    writeln!(
                        out,
                        "let _b{i}=_bo+{i}u;let _u{i}=((({}>>((_b{i}&3u)*8u))&1u)!=0u);",
                        self.rd_word(&p.base, &format!("_b{i}>>2u"))
                    )
                    .unwrap();
                }
                let args: Vec<String> = (0..lanes).map(|i| format!("_u{i}")).collect();
                writeln!(out, "{dst}=vec{lanes}<bool>({});}}", args.join(",")).unwrap();
            }
            _ => return Err("unsupported compute load type"),
        }
        Ok(())
    }

    fn emit_load(&self, dst: &str, ty: TypeId, ptr: Value, out: &mut String) -> Result<()> {
        let p = self.ptr_of(ptr)?;
        self.emit_load_at(dst, ty, &p, out)
    }

    fn emit_store_at(&self, p: &PtrAddr, val: Value, out: &mut String) -> Result<()> {
        let ty = self.module.value_ty(self.func, val).ok_or("store ty")?;
        let bo = &p.byte_off;
        if let Some(words) = self.agg_words(ty) {
            let bytes = self.layout.alloc_size(ty).ok_or("agg store size")? as u32;
            let src = self.val_or_agg(val)?;
            writeln!(out, "{{let _bo={bo};let _src={src};").unwrap();
            if bytes % 4 == 0 {
                writeln!(
                    out,
                    "if((_bo&3u)==0u){{let _w0=_bo>>2u;for(var _i=0u;_i<{words}u;_i++){{"
                )
                .unwrap();
                self.emit_wr_word(&p.base, "_w0+_i", "_src[_i]", out);
                writeln!(out, "}}}}else{{").unwrap();
            }
            writeln!(
                out,
                "for(var _bi=0u;_bi<{bytes}u;_bi++){{let _bt=(_src[_bi>>2u]>>((_bi&3u)*8u))&255u;"
            )
            .unwrap();
            self.emit_rmw_bits(&p.base, "_bo+_bi", 255, "_bt", out);
            writeln!(out, "}}").unwrap();
            if bytes % 4 == 0 {
                writeln!(out, "}}").unwrap();
            }
            writeln!(out, "}}").unwrap();
            return Ok(());
        }
        let (elem, lanes) = self.shape(ty)?;
        let x = self.val(val)?;
        let swiz = ["x", "y", "z", "w"];
        match (elem, lanes) {
            (Type::Float, 1) => {
                self.emit_wr_word(
                    &p.base,
                    &format!("({bo})>>2u"),
                    &format!("bitcast<u32>({x})"),
                    out,
                );
            }
            (Type::Int(32), 1) => {
                self.emit_wr_word(&p.base, &format!("({bo})>>2u"), &x, out);
            }
            (Type::Int(64), 1) => {
                writeln!(out, "{{let _wi=({bo})>>2u;").unwrap();
                self.emit_wr_word(&p.base, "_wi", &x, out);
                self.emit_wr_word(&p.base, "_wi+1u", "0u", out);
                writeln!(out, "}}").unwrap();
            }
            (Type::Half, 1) => {
                self.emit_rmw_bits(
                    &p.base,
                    bo,
                    65535,
                    &format!("pack2x16float(vec2f({x},0.0))"),
                    out,
                );
            }
            (Type::Half, 2) => {
                writeln!(out, "{{let _bo={bo};let _xv={x};if((_bo&2u)==0u){{").unwrap();
                self.emit_wr_word(&p.base, "_bo>>2u", "pack2x16float(_xv)", out);
                writeln!(out, "}}else{{").unwrap();
                self.emit_rmw_bits(&p.base, "_bo", 65535, "pack2x16float(vec2f(_xv.x,0.0))", out);
                self.emit_rmw_bits(
                    &p.base,
                    "_bo+2u",
                    65535,
                    "pack2x16float(vec2f(_xv.y,0.0))",
                    out,
                );
                writeln!(out, "}}}}").unwrap();
            }
            (Type::Half, 3) => {
                writeln!(out, "{{let _bo={bo};let _xv={x};if((_bo&2u)==0u){{").unwrap();
                self.emit_wr_word(&p.base, "_bo>>2u", "pack2x16float(_xv.xy)", out);
                self.emit_rmw_bits(
                    &p.base,
                    "_bo+4u",
                    65535,
                    "pack2x16float(vec2f(_xv.z,0.0))",
                    out,
                );
                writeln!(out, "}}else{{").unwrap();
                for i in 0..3usize {
                    self.emit_rmw_bits(
                        &p.base,
                        &format!("_bo+{}u", i * 2),
                        65535,
                        &format!("pack2x16float(vec2f(_xv.{},0.0))", swiz[i]),
                        out,
                    );
                }
                writeln!(out, "}}}}").unwrap();
            }
            (Type::Half, 4) => {
                writeln!(out, "{{let _bo={bo};let _xv={x};if((_bo&2u)==0u){{").unwrap();
                self.emit_wr_word(&p.base, "_bo>>2u", "pack2x16float(_xv.xy)", out);
                self.emit_wr_word(&p.base, "(_bo>>2u)+1u", "pack2x16float(_xv.zw)", out);
                writeln!(out, "}}else{{").unwrap();
                for i in 0..4usize {
                    self.emit_rmw_bits(
                        &p.base,
                        &format!("_bo+{}u", i * 2),
                        65535,
                        &format!("pack2x16float(vec2f(_xv.{},0.0))", swiz[i]),
                        out,
                    );
                }
                writeln!(out, "}}}}").unwrap();
            }
            (Type::Int(16), 1) => {
                self.emit_rmw_bits(&p.base, bo, 65535, &x, out);
            }
            (Type::Int(16), 2..=4) => {
                writeln!(out, "{{let _bo={bo};let _xv={x};").unwrap();
                for i in 0..lanes as usize {
                    self.emit_rmw_bits(
                        &p.base,
                        &format!("_bo+{}u", i * 2),
                        65535,
                        &format!("_xv.{}", swiz[i]),
                        out,
                    );
                }
                writeln!(out, "}}").unwrap();
            }
            (Type::Int(8), 1) => {
                self.emit_rmw_bits(&p.base, bo, 255, &x, out);
            }
            (Type::Int(8), 2..=4) => {
                writeln!(out, "{{let _bo={bo};let _xv={x};").unwrap();
                for i in 0..lanes as usize {
                    self.emit_rmw_bits(
                        &p.base,
                        &format!("_bo+{i}u"),
                        255,
                        &format!("_xv.{}", swiz[i]),
                        out,
                    );
                }
                writeln!(out, "}}").unwrap();
            }
            (Type::Int(1), 1) => {
                self.emit_rmw_bits(&p.base, bo, 255, &format!("select(0u,1u,{x})"), out);
            }
            (Type::Int(1), 2..=4) => {
                writeln!(out, "{{let _bo={bo};let _xv={x};").unwrap();
                for i in 0..lanes as usize {
                    self.emit_rmw_bits(
                        &p.base,
                        &format!("_bo+{i}u"),
                        255,
                        &format!("select(0u,1u,_xv.{})", swiz[i]),
                        out,
                    );
                }
                writeln!(out, "}}").unwrap();
            }
            (Type::Float, 2..=4) => {
                writeln!(out, "{{let _w0=({bo})>>2u;let _xv={x};").unwrap();
                for i in 0..lanes as usize {
                    self.emit_wr_word(
                        &p.base,
                        &format!("_w0+{i}u"),
                        &format!("bitcast<u32>(_xv.{})", swiz[i]),
                        out,
                    );
                }
                writeln!(out, "}}").unwrap();
            }
            (Type::Int(32), 2..=4) => {
                writeln!(out, "{{let _w0=({bo})>>2u;let _xv={x};").unwrap();
                for i in 0..lanes as usize {
                    self.emit_wr_word(
                        &p.base,
                        &format!("_w0+{i}u"),
                        &format!("_xv.{}", swiz[i]),
                        out,
                    );
                }
                writeln!(out, "}}").unwrap();
            }
            (Type::Int(64), 2..=4) => {
                writeln!(out, "{{let _w0=({bo})>>2u;let _xv={x};").unwrap();
                for i in 0..lanes as usize {
                    self.emit_wr_word(
                        &p.base,
                        &format!("_w0+{}u", i * 2),
                        &format!("_xv.{}", swiz[i]),
                        out,
                    );
                    self.emit_wr_word(&p.base, &format!("_w0+{}u", i * 2 + 1), "0u", out);
                }
                writeln!(out, "}}").unwrap();
            }
            _ => return Err("unsupported compute store type"),
        }
        Ok(())
    }

    fn emit_store(&self, ptr: Value, val: Value, out: &mut String) -> Result<()> {
        let p = self.ptr_of(ptr)?;
        self.emit_store_at(&p, val, out)
    }

    fn agg_member_offset(&self, mut cur_ty: TypeId, indices: &[u32]) -> Result<(TypeId, u32)> {
        let mut off = 0u32;
        for &idx in indices {
            let fi = idx as usize;
            match self.ty(cur_ty)? {
                Type::Struct { fields, .. } => {
                    let offsets = self.layout.field_offsets(cur_ty).ok_or("struct offsets")?;
                    off += *offsets.get(fi).ok_or("field off")? as u32;
                    cur_ty = *fields.get(fi).ok_or("field ty")?;
                }
                Type::Array { elem, len } => {
                    if idx as u64 >= *len {
                        return Err("array index");
                    }
                    let stride = self.layout.alloc_size(*elem).ok_or("elem stride")? as u32;
                    off += idx.wrapping_mul(stride);
                    cur_ty = *elem;
                }
                _ => return Err("unsupported aggregate index"),
            }
        }
        Ok((cur_ty, off))
    }

    fn emit_atomic_cas_op(
        &self,
        dst: Option<&str>,
        arr: &str,
        idx_expr: &str,
        next_expr: &str,
        is_float: bool,
        out: &mut String,
    ) {
        writeln!(
            out,
            "{{let _wi={idx_expr};var _old=atomicLoad(&{arr}[_wi]);loop{{let _nxt={next_expr};\
let _cx=atomicCompareExchangeWeak(&{arr}[_wi],_old,_nxt);if(_cx.exchanged){{break;}}_old=_cx.old_value;}}"
        )
        .unwrap();
        if let Some(d) = dst {
            if is_float {
                writeln!(out, "{d}=bitcast<f32>(_old);}}").unwrap();
            } else {
                writeln!(out, "{d}=_old;}}").unwrap();
            }
        } else {
            writeln!(out, "}}").unwrap();
        }
    }

    fn emit_air_atomic(
        &self,
        dst: &str,
        inst: &Inst,
        at: &air::intrinsics::Atomic,
        args: &[Value],
        out: &mut String,
    ) -> Result<()> {
        if !matches!(at.ty.elem, Elem::I32 | Elem::F32) || at.ty.lanes != 1 {
            return Err("unsupported compute atomic type");
        }
        let ptr = *args.first().ok_or("atomic ptr")?;
        let p = self.ptr_of(ptr)?;
        let arr = self.array_name(&p.base);
        let wi = format!("({})>>2u", p.byte_off);
        let is_f32 = at.ty.elem == Elem::F32;

        // Thread-private atomics (MSL 4.1) run on stack var `stk{id}` with plain ops.
        if !self.is_atomic_base(&p.base) {
            match at.op {
                AtomicOp::Load => {
                    let rd = format!("{arr}[{wi}]");
                    writeln!(
                        out,
                        "{dst}={};",
                        if is_f32 {
                            format!("bitcast<f32>({rd})")
                        } else {
                            rd
                        }
                    )
                    .unwrap();
                }
                AtomicOp::Store => {
                    let v = self.val(*args.get(1).ok_or("atomic val")?)?;
                    writeln!(
                        out,
                        "{arr}[{wi}]={};",
                        if is_f32 { format!("bitcast<u32>({v})") } else { v }
                    )
                    .unwrap();
                }
                AtomicOp::Xchg => {
                    let v = self.val(*args.get(1).ok_or("atomic val")?)?;
                    writeln!(
                        out,
                        "{{let _wi={wi};let _old={arr}[_wi];{arr}[_wi]={};{}}}",
                        if is_f32 { format!("bitcast<u32>({v})") } else { v },
                        if at.fetch {
                            format!(
                                "{dst}={};",
                                if is_f32 {
                                    "bitcast<f32>(_old)"
                                } else {
                                    "_old"
                                }
                            )
                        } else {
                            String::new()
                        }
                    )
                    .unwrap();
                }
                _ => return Err("unsupported private atomic"),
            }
            return Ok(());
        }

        let dopt = if at.fetch && !matches!(self.ty(inst.ty)?, Type::Void) {
            Some(dst)
        } else {
            None
        };
        match at.op {
            AtomicOp::Load => {
                if let Some(d) = dopt {
                    writeln!(
                        out,
                        "{d}={};",
                        if is_f32 {
                            format!("bitcast<f32>(atomicLoad(&{arr}[{wi}]))")
                        } else {
                            format!("atomicLoad(&{arr}[{wi}])")
                        }
                    )
                    .unwrap();
                }
            }
            AtomicOp::Store => {
                let v = self.val(*args.get(1).ok_or("atomic val")?)?;
                writeln!(
                    out,
                    "atomicStore(&{arr}[{wi}],{});",
                    if is_f32 { format!("bitcast<u32>({v})") } else { v }
                )
                .unwrap();
            }
            AtomicOp::Add if !is_f32 => {
                let v = self.val(*args.get(1).ok_or("atomic val")?)?;
                let call = format!("atomicAdd(&{arr}[{wi}],{v})");
                if let Some(d) = dopt {
                    writeln!(out, "{d}={call};").unwrap();
                } else {
                    writeln!(out, "_={call};").unwrap();
                }
            }
            AtomicOp::Sub if !is_f32 => {
                let v = self.val(*args.get(1).ok_or("atomic val")?)?;
                let call = format!("atomicSub(&{arr}[{wi}],{v})");
                if let Some(d) = dopt {
                    writeln!(out, "{d}={call};").unwrap();
                } else {
                    writeln!(out, "_={call};").unwrap();
                }
            }
            AtomicOp::And if !is_f32 => {
                let v = self.val(*args.get(1).ok_or("atomic val")?)?;
                let call = format!("atomicAnd(&{arr}[{wi}],{v})");
                if let Some(d) = dopt {
                    writeln!(out, "{d}={call};").unwrap();
                } else {
                    writeln!(out, "_={call};").unwrap();
                }
            }
            AtomicOp::Or if !is_f32 => {
                let v = self.val(*args.get(1).ok_or("atomic val")?)?;
                let call = format!("atomicOr(&{arr}[{wi}],{v})");
                if let Some(d) = dopt {
                    writeln!(out, "{d}={call};").unwrap();
                } else {
                    writeln!(out, "_={call};").unwrap();
                }
            }
            AtomicOp::Xor if !is_f32 => {
                let v = self.val(*args.get(1).ok_or("atomic val")?)?;
                let call = format!("atomicXor(&{arr}[{wi}],{v})");
                if let Some(d) = dopt {
                    writeln!(out, "{d}={call};").unwrap();
                } else {
                    writeln!(out, "_={call};").unwrap();
                }
            }
            AtomicOp::Xchg => {
                let v = self.val(*args.get(1).ok_or("atomic val")?)?;
                let vb = if is_f32 { format!("bitcast<u32>({v})") } else { v };
                let call = format!("atomicExchange(&{arr}[{wi}],{vb})");
                if let Some(d) = dopt {
                    writeln!(
                        out,
                        "{d}={};",
                        if is_f32 {
                            format!("bitcast<f32>({call})")
                        } else {
                            call
                        }
                    )
                    .unwrap();
                } else {
                    writeln!(out, "_={call};").unwrap();
                }
            }
            AtomicOp::Min if !is_f32 && at.sign == Some(Sign::Unsigned) => {
                let v = self.val(*args.get(1).ok_or("atomic val")?)?;
                let call = format!("atomicMin(&{arr}[{wi}],{v})");
                if let Some(d) = dopt {
                    writeln!(out, "{d}={call};").unwrap();
                } else {
                    writeln!(out, "_={call};").unwrap();
                }
            }
            AtomicOp::Max if !is_f32 && at.sign == Some(Sign::Unsigned) => {
                let v = self.val(*args.get(1).ok_or("atomic val")?)?;
                let call = format!("atomicMax(&{arr}[{wi}],{v})");
                if let Some(d) = dopt {
                    writeln!(out, "{d}={call};").unwrap();
                } else {
                    writeln!(out, "_={call};").unwrap();
                }
            }
            AtomicOp::Min if !is_f32 => {
                let v = self.val(*args.get(1).ok_or("atomic val")?)?;
                self.emit_atomic_cas_op(
                    dopt,
                    &arr,
                    &wi,
                    &format!("bitcast<u32>(min(bitcast<i32>(_old),bitcast<i32>({v})))"),
                    false,
                    out,
                );
            }
            AtomicOp::Max if !is_f32 => {
                let v = self.val(*args.get(1).ok_or("atomic val")?)?;
                self.emit_atomic_cas_op(
                    dopt,
                    &arr,
                    &wi,
                    &format!("bitcast<u32>(max(bitcast<i32>(_old),bitcast<i32>({v})))"),
                    false,
                    out,
                );
            }
            AtomicOp::Add if is_f32 => {
                let v = self.val(*args.get(1).ok_or("atomic val")?)?;
                self.emit_atomic_cas_op(
                    dopt,
                    &arr,
                    &wi,
                    &format!("bitcast<u32>(bitcast<f32>(_old)+({v}))"),
                    true,
                    out,
                );
            }
            AtomicOp::Sub if is_f32 => {
                let v = self.val(*args.get(1).ok_or("atomic val")?)?;
                self.emit_atomic_cas_op(
                    dopt,
                    &arr,
                    &wi,
                    &format!("bitcast<u32>(bitcast<f32>(_old)-({v}))"),
                    true,
                    out,
                );
            }
            AtomicOp::Min if is_f32 => {
                let v = self.val(*args.get(1).ok_or("atomic val")?)?;
                self.emit_atomic_cas_op(
                    dopt,
                    &arr,
                    &wi,
                    &format!("bitcast<u32>(min(bitcast<f32>(_old),{v}))"),
                    true,
                    out,
                );
            }
            AtomicOp::Max if is_f32 => {
                let v = self.val(*args.get(1).ok_or("atomic val")?)?;
                self.emit_atomic_cas_op(
                    dopt,
                    &arr,
                    &wi,
                    &format!("bitcast<u32>(max(bitcast<f32>(_old),{v}))"),
                    true,
                    out,
                );
            }
            AtomicOp::CmpXchgWeak => {
                let exp_ptr = self.ptr_of(*args.get(1).ok_or("cmpxchg exp")?)?;
                let des = self.val(*args.get(2).ok_or("cmpxchg des")?)?;
                let des_bits = if is_f32 {
                    format!("bitcast<u32>({des})")
                } else {
                    des
                };
                let exp_rd = self.rd_word(&exp_ptr.base, &format!("({})>>2u", exp_ptr.byte_off));
                writeln!(
                    out,
                    "{{let _exp={exp_rd};let _cx=atomicCompareExchangeWeak(&{arr}[{wi}],_exp,{des_bits});\
if(!_cx.exchanged){{"
                )
                .unwrap();
                self.emit_wr_word(
                    &exp_ptr.base,
                    &format!("({})>>2u", exp_ptr.byte_off),
                    "_cx.old_value",
                    out,
                );
                writeln!(out, "}}").unwrap();
                if let Some(d) = dopt {
                    if matches!(self.ty(inst.ty)?, Type::Int(1)) {
                        writeln!(out, "{d}=_cx.exchanged;").unwrap();
                    } else if is_f32 {
                        writeln!(out, "{d}=bitcast<f32>(_cx.old_value);").unwrap();
                    } else {
                        writeln!(out, "{d}=_cx.old_value;").unwrap();
                    }
                }
                writeln!(out, "}}").unwrap();
            }
            _ => return Err("unsupported compute atomic op"),
        }
        Ok(())
    }

    fn emit_inst(
        &self,
        id: InstId,
        inst: &Inst,
        bidx: usize,
        out: &mut String,
    ) -> Result<()> {
        use InstKind as I;
        let dst = format!("v{}", id.index());
        match &inst.kind {
            I::Alloca { .. } | I::Gep { .. } | I::Fence(_) => {}
            I::Cast {
                op: CastOp::Bitcast | CastOp::AddrSpaceCast,
                ..
            } if matches!(self.ty(inst.ty)?, Type::Ptr { .. }) => {}
            I::Load { ptr, .. } => self.emit_load(&dst, inst.ty, *ptr, out)?,
            I::Store { ptr, val, .. } => self.emit_store(*ptr, *val, out)?,
            I::AtomicRmw { op, ptr, val, .. } => {
                let p = self.ptr_of(*ptr)?;
                let arr = self.array_name(&p.base);
                let wi = format!("({})>>2u", p.byte_off);
                let v = self.val(*val)?;
                let is_f32 = matches!(self.ty(inst.ty)?, Type::Float);
                if !self.is_atomic_base(&p.base) {
                    return Err("non-atomic rmw target");
                }
                match op {
                    AtomicRmwOp::Xchg => {
                        let vb = if is_f32 { format!("bitcast<u32>({v})") } else { v };
                        let c = format!("atomicExchange(&{arr}[{wi}],{vb})");
                        writeln!(
                            out,
                            "{dst}={};",
                            if is_f32 { format!("bitcast<f32>({c})") } else { c }
                        )
                        .unwrap();
                    }
                    AtomicRmwOp::Add => writeln!(out, "{dst}=atomicAdd(&{arr}[{wi}],{v});").unwrap(),
                    AtomicRmwOp::Sub => writeln!(out, "{dst}=atomicSub(&{arr}[{wi}],{v});").unwrap(),
                    AtomicRmwOp::And => writeln!(out, "{dst}=atomicAnd(&{arr}[{wi}],{v});").unwrap(),
                    AtomicRmwOp::Or => writeln!(out, "{dst}=atomicOr(&{arr}[{wi}],{v});").unwrap(),
                    AtomicRmwOp::Xor => writeln!(out, "{dst}=atomicXor(&{arr}[{wi}],{v});").unwrap(),
                    AtomicRmwOp::UMin => {
                        writeln!(out, "{dst}=atomicMin(&{arr}[{wi}],{v});").unwrap()
                    }
                    AtomicRmwOp::UMax => {
                        writeln!(out, "{dst}=atomicMax(&{arr}[{wi}],{v});").unwrap()
                    }
                    AtomicRmwOp::Nand => {
                        self.emit_atomic_cas_op(Some(&dst), &arr, &wi, &format!("~(_old&{v})"), false, out);
                    }
                    AtomicRmwOp::Min => {
                        self.emit_atomic_cas_op(
                            Some(&dst),
                            &arr,
                            &wi,
                            &format!("bitcast<u32>(min(bitcast<i32>(_old),bitcast<i32>({v})))"),
                            false,
                            out,
                        );
                    }
                    AtomicRmwOp::Max => {
                        self.emit_atomic_cas_op(
                            Some(&dst),
                            &arr,
                            &wi,
                            &format!("bitcast<u32>(max(bitcast<i32>(_old),bitcast<i32>({v})))"),
                            false,
                            out,
                        );
                    }
                    AtomicRmwOp::FAdd => {
                        self.emit_atomic_cas_op(
                            Some(&dst),
                            &arr,
                            &wi,
                            &format!("bitcast<u32>(bitcast<f32>(_old)+({v}))"),
                            true,
                            out,
                        );
                    }
                    AtomicRmwOp::FSub => {
                        self.emit_atomic_cas_op(
                            Some(&dst),
                            &arr,
                            &wi,
                            &format!("bitcast<u32>(bitcast<f32>(_old)-({v}))"),
                            true,
                            out,
                        );
                    }
                    AtomicRmwOp::FMin => {
                        self.emit_atomic_cas_op(
                            Some(&dst),
                            &arr,
                            &wi,
                            &format!("bitcast<u32>(min(bitcast<f32>(_old),{v}))"),
                            true,
                            out,
                        );
                    }
                    AtomicRmwOp::FMax => {
                        self.emit_atomic_cas_op(
                            Some(&dst),
                            &arr,
                            &wi,
                            &format!("bitcast<u32>(max(bitcast<f32>(_old),{v}))"),
                            true,
                            out,
                        );
                    }
                    AtomicRmwOp::UIncWrap => {
                        self.emit_atomic_cas_op(
                            Some(&dst),
                            &arr,
                            &wi,
                            &format!("select(_old+1u,0u,_old>={v})"),
                            false,
                            out,
                        );
                    }
                    AtomicRmwOp::UDecWrap => {
                        self.emit_atomic_cas_op(
                            Some(&dst),
                            &arr,
                            &wi,
                            &format!("select(_old-1u,{v},_old==0u||_old>{v})"),
                            false,
                            out,
                        );
                    }
                }
            }
            I::CmpXchg { ptr, cmp, new, .. } => {
                let p = self.ptr_of(*ptr)?;
                if !self.is_atomic_base(&p.base) {
                    return Err("non-atomic cmpxchg target");
                }
                let arr = self.array_name(&p.base);
                let wi = format!("({})>>2u", p.byte_off);
                let c_ty = self.module.value_ty(self.func, *cmp).ok_or("cmpxchg ty")?;
                let is_f32 = matches!(self.ty(c_ty)?, Type::Float);
                let cmp_v = self.val(*cmp)?;
                let new_v = self.val(*new)?;
                let cmp_b = if is_f32 {
                    format!("bitcast<u32>({cmp_v})")
                } else {
                    cmp_v
                };
                let new_b = if is_f32 {
                    format!("bitcast<u32>({new_v})")
                } else {
                    new_v
                };
                let offsets = self
                    .layout
                    .field_offsets(inst.ty)
                    .ok_or("cmpxchg struct offsets")?;
                let ok_off = *offsets.get(1).ok_or("cmpxchg ok off")? as u32;
                writeln!(
                    out,
                    "{{let _cx=atomicCompareExchangeWeak(&{arr}[{wi}],{cmp_b},{new_b});\
{dst}[0u]=_cx.old_value;let _ok=select(0u,1u,_cx.exchanged);"
                )
                .unwrap();
                self.emit_rmw_bits(
                    &BasePtr::Agg(id.index()),
                    &format!("{ok_off}u"),
                    255,
                    "_ok",
                    out,
                );
                writeln!(out, "}}").unwrap();
            }
            I::Phi { incoming, .. } => {
                if self.agg_words(inst.ty).is_none() && self.wgsl_ty(inst.ty)?.is_none() {
                    return Ok(());
                }
                for (i, (v, from)) in incoming.iter().enumerate() {
                    let kw = if i == 0 { "if" } else { "else if" };
                    writeln!(
                        out,
                        "{kw}(prev=={}u){{{dst}={};}}",
                        from.index(),
                        self.val_or_agg(*v)?
                    )
                    .unwrap();
                }
            }
            I::BinOp {
                op,
                a: lhs,
                b: rhs,
                ..
            } => {
                let a = self.val(*lhs)?;
                let b = self.val(*rhs)?;
                let (elem, lanes) = self.shape(inst.ty)?;
                let signed_ty = Self::signed_ty(lanes);
                let unsigned_ty = Self::unsigned_ty(lanes);
                let is_bool = matches!(elem, Type::Int(1));
                let sh_mask = Self::u_splat(lanes, "31u");
                let expr = match op {
                    BinOp::Add | BinOp::FAdd => format!("({a}+{b})"),
                    BinOp::Sub | BinOp::FSub => format!("({a}-{b})"),
                    BinOp::Mul | BinOp::FMul => format!("({a}*{b})"),
                    BinOp::UDiv | BinOp::FDiv => format!("({a}/{b})"),
                    BinOp::URem => format!("({a}%{b})"),
                    BinOp::FRem => format!("({a}-{b}*trunc({a}/{b}))"),
                    BinOp::SDiv => format!(
                        "bitcast<{unsigned_ty}>(bitcast<{signed_ty}>({a})/bitcast<{signed_ty}>({b}))"
                    ),
                    BinOp::SRem => format!(
                        "bitcast<{unsigned_ty}>(bitcast<{signed_ty}>({a})%bitcast<{signed_ty}>({b}))"
                    ),
                    BinOp::And if is_bool => {
                        if lanes == 1 {
                            format!("({a}&&{b})")
                        } else {
                            format!("({a}&{b})")
                        }
                    }
                    BinOp::Or if is_bool => {
                        if lanes == 1 {
                            format!("({a}||{b})")
                        } else {
                            format!("({a}|{b})")
                        }
                    }
                    BinOp::Xor if is_bool => format!("({a}!={b})"),
                    BinOp::And => format!("({a}&{b})"),
                    BinOp::Or => format!("({a}|{b})"),
                    BinOp::Xor => format!("({a}^{b})"),
                    BinOp::Shl => format!("({a}<<({b}&{sh_mask}))"),
                    BinOp::LShr => format!("({a}>>({b}&{sh_mask}))"),
                    BinOp::AShr => match elem {
                        Type::Int(8) => {
                            let s24 = Self::u_splat(lanes, "24u");
                            format!(
                                "bitcast<{unsigned_ty}>(((bitcast<{signed_ty}>({a})<<{s24})>>{s24})>>({b}&{sh_mask}))"
                            )
                        }
                        Type::Int(16) => {
                            let s16 = Self::u_splat(lanes, "16u");
                            format!(
                                "bitcast<{unsigned_ty}>(((bitcast<{signed_ty}>({a})<<{s16})>>{s16})>>({b}&{sh_mask}))"
                            )
                        }
                        _ => format!(
                            "bitcast<{unsigned_ty}>(bitcast<{signed_ty}>({a})>>({b}&{sh_mask}))"
                        ),
                    },
                };
                let masked = match elem {
                    Type::Int(8) => format!("({expr}&{})", Self::u_splat(lanes, "255u")),
                    Type::Int(16) => format!("({expr}&{})", Self::u_splat(lanes, "65535u")),
                    _ => expr,
                };
                writeln!(out, "{dst}={masked};").unwrap();
            }
            I::FNeg { v, .. } => {
                writeln!(out, "{dst}=-({});", self.val(*v)?).unwrap();
            }
            I::ICmp {
                pred,
                a: lhs,
                b: rhs,
            } => {
                let a = self.val(*lhs)?;
                let b = self.val(*rhs)?;
                let lty = self.module.value_ty(self.func, *lhs).ok_or("icmp ty")?;
                let (lelem, lanes) = self.shape(lty)?;
                let st = Self::signed_ty(lanes);
                let sext_arg = |s: &str| match lelem {
                    Type::Int(8) => {
                        let sh = Self::u_splat(lanes, "24u");
                        format!("((bitcast<{st}>({s})<<{sh})>>{sh})")
                    }
                    Type::Int(16) => {
                        let sh = Self::u_splat(lanes, "16u");
                        format!("((bitcast<{st}>({s})<<{sh})>>{sh})")
                    }
                    _ => format!("bitcast<{st}>({s})"),
                };
                let expr = match pred {
                    IntPredicate::Eq => format!("({a}=={b})"),
                    IntPredicate::Ne => format!("({a}!={b})"),
                    IntPredicate::Ugt => format!("({a}>{b})"),
                    IntPredicate::Uge => format!("({a}>={b})"),
                    IntPredicate::Ult => format!("({a}<{b})"),
                    IntPredicate::Ule => format!("({a}<={b})"),
                    IntPredicate::Sgt => format!("({}>{})", sext_arg(&a), sext_arg(&b)),
                    IntPredicate::Sge => format!("({}>={})", sext_arg(&a), sext_arg(&b)),
                    IntPredicate::Slt => format!("({}<{})", sext_arg(&a), sext_arg(&b)),
                    IntPredicate::Sle => format!("({}<={})", sext_arg(&a), sext_arg(&b)),
                };
                writeln!(out, "{dst}={expr};").unwrap();
            }
            I::FCmp {
                pred,
                a: lhs,
                b: rhs,
                ..
            } => {
                let a = self.val(*lhs)?;
                let b = self.val(*rhs)?;
                let expr = match pred {
                    FloatPredicate::Oeq | FloatPredicate::Ueq => format!("({a}=={b})"),
                    FloatPredicate::One | FloatPredicate::Une => format!("({a}!={b})"),
                    FloatPredicate::Ogt | FloatPredicate::Ugt => format!("({a}>{b})"),
                    FloatPredicate::Oge | FloatPredicate::Uge => format!("({a}>={b})"),
                    FloatPredicate::Olt | FloatPredicate::Ult => format!("({a}<{b})"),
                    FloatPredicate::Ole | FloatPredicate::Ule => format!("({a}<={b})"),
                    FloatPredicate::True => "true".to_string(),
                    FloatPredicate::False => "false".to_string(),
                    FloatPredicate::Ord => format!("(({a}=={a})&&({b}=={b}))"),
                    FloatPredicate::Uno => format!("(({a}!={a})||({b}!={b}))"),
                };
                writeln!(out, "{dst}={expr};").unwrap();
            }
            I::Select {
                c: cond, t, f, ..
            } => {
                writeln!(
                    out,
                    "{dst}=select({},{},{});",
                    self.val(*f)?,
                    self.val(*t)?,
                    self.val(*cond)?
                )
                .unwrap();
            }
            I::Freeze(v) => {
                writeln!(out, "{dst}={};", self.val_or_agg(*v)?).unwrap();
            }
            I::Cast { op, v } => {
                let x = self.val(*v)?;
                let dst_ty = self.wgsl_ty(inst.ty)?.ok_or("cast dst")?;
                let (delem, dlanes) = self.shape(inst.ty)?;
                let src_tid = self.module.value_ty(self.func, *v).ok_or("cast src")?;
                let (selem, slanes) = self.shape(src_tid)?;
                let st = Self::signed_ty(dlanes);
                let ut = Self::unsigned_ty(dlanes);
                let expr = match op {
                    CastOp::FPTrunc | CastOp::FPExt => x,
                    CastOp::Trunc => match delem {
                        Type::Int(1) => format!("(({x}&{})!={})", Self::u_splat(dlanes, "1u"), Self::u_splat(dlanes, "0u")),
                        Type::Int(8) => format!("({x}&{})", Self::u_splat(dlanes, "255u")),
                        Type::Int(16) => format!("({x}&{})", Self::u_splat(dlanes, "65535u")),
                        _ => x,
                    },
                    CastOp::ZExt => match selem {
                        Type::Int(1) => format!("select({},{},{x})", Self::u_splat(dlanes, "0u"), Self::u_splat(dlanes, "1u")),
                        Type::Int(8) => format!("({x}&{})", Self::u_splat(dlanes, "255u")),
                        Type::Int(16) => format!("({x}&{})", Self::u_splat(dlanes, "65535u")),
                        _ => x,
                    },
                    CastOp::SExt => match selem {
                        Type::Int(1) => format!("select({},{},{x})", Self::u_splat(dlanes, "0u"), Self::u_splat(dlanes, "4294967295u")),
                        Type::Int(8) => {
                            let sh = Self::u_splat(dlanes, "24u");
                            let base = format!("bitcast<{ut}>((bitcast<{st}>({x})<<{sh})>>{sh})");
                            if matches!(delem, Type::Int(16)) {
                                format!("({base}&{})", Self::u_splat(dlanes, "65535u"))
                            } else {
                                base
                            }
                        }
                        Type::Int(16) => {
                            let sh = Self::u_splat(dlanes, "16u");
                            format!("bitcast<{ut}>((bitcast<{st}>({x})<<{sh})>>{sh})")
                        }
                        _ => x,
                    },
                    CastOp::UIToFP => format!("{dst_ty}({x})"),
                    CastOp::SIToFP => match selem {
                        Type::Int(8) => {
                            let sh = Self::u_splat(dlanes, "24u");
                            format!("{dst_ty}((bitcast<{st}>({x})<<{sh})>>{sh})")
                        }
                        Type::Int(16) => {
                            let sh = Self::u_splat(dlanes, "16u");
                            format!("{dst_ty}((bitcast<{st}>({x})<<{sh})>>{sh})")
                        }
                        _ => format!("{dst_ty}(bitcast<{st}>({x}))"),
                    },
                    CastOp::FPToUI => format!("{dst_ty}({x})"),
                    CastOp::FPToSI => format!("bitcast<{dst_ty}>({st}({x}))"),
                    CastOp::Bitcast => match (selem, slanes, delem, dlanes) {
                        (Type::Half, 1, Type::Int(16), 1) => {
                            format!("(pack2x16float(vec2f({x},0.0))&65535u)")
                        }
                        (Type::Int(16), 1, Type::Half, 1) => {
                            format!("unpack2x16float({x}&65535u).x")
                        }
                        (Type::Half, 2, Type::Int(32), 1) => format!("pack2x16float({x})"),
                        (Type::Int(32), 1, Type::Half, 2) => format!("unpack2x16float({x})"),
                        (Type::Half, 2, Type::Float, 1) => {
                            format!("bitcast<f32>(pack2x16float({x}))")
                        }
                        (Type::Float, 1, Type::Half, 2) => {
                            format!("unpack2x16float(bitcast<u32>({x}))")
                        }
                        (Type::Half, 4, Type::Int(32), 2) => {
                            format!("vec2u(pack2x16float({x}.xy),pack2x16float({x}.zw))")
                        }
                        (Type::Int(32), 2, Type::Half, 4) => {
                            format!("vec4f(unpack2x16float({x}.x),unpack2x16float({x}.y))")
                        }
                        (Type::Int(8), 4, Type::Int(32), 1) => format!(
                            "(({x}.x&255u)|(({x}.y&255u)<<8u)|(({x}.z&255u)<<16u)|(({x}.w&255u)<<24u))"
                        ),
                        (Type::Int(32), 1, Type::Int(8), 4) => format!(
                            "vec4u({x}&255u,({x}>>8u)&255u,({x}>>16u)&255u,({x}>>24u)&255u)"
                        ),
                        (Type::Int(16), 2, Type::Int(32), 1) => {
                            format!("(({x}.x&65535u)|(({x}.y&65535u)<<16u))")
                        }
                        (Type::Int(32), 1, Type::Int(16), 2) => {
                            format!("vec2u({x}&65535u,({x}>>16u)&65535u)")
                        }
                        _ if slanes == dlanes
                            && matches!(
                                (selem, delem),
                                (Type::Float, Type::Int(32))
                                    | (Type::Int(32), Type::Float)
                                    | (Type::Float, Type::Float)
                                    | (Type::Int(32), Type::Int(32))
                                    | (Type::Half, Type::Half)
                            ) =>
                        {
                            format!("bitcast<{dst_ty}>({x})")
                        }
                        _ => return Err("unsupported compute bitcast"),
                    },
                    _ => return Err("unsupported compute cast"),
                };
                writeln!(out, "{dst}={expr};").unwrap();
            }
            I::ExtractElement { vec, idx } => {
                let v = self.val(*vec)?;
                let i = self.val(*idx)?;
                writeln!(out, "{dst}={v}[{i}];").unwrap();
            }
            I::InsertElement { vec, elt, idx } => {
                let v = self.val(*vec)?;
                let e = self.val(*elt)?;
                let i = self.val(*idx)?;
                writeln!(out, "{dst}={v};{dst}[{i}]={e};").unwrap();
            }
            I::ShuffleVector { a, b, mask } => {
                let va = self.val(*a)?;
                let vb = self.val(*b)?;
                let aty = self.module.value_ty(self.func, *a).ok_or("shuf ty")?;
                let (_, alanes) = self.shape(aty)?;
                let dty = self.wgsl_ty(inst.ty)?.ok_or("shuf dst")?;
                let mut comps = Vec::with_capacity(mask.len());
                for m in mask {
                    match m {
                        Some(i) if *i < alanes => comps.push(format!("{va}[{i}u]")),
                        Some(i) => comps.push(format!("{vb}[{}u]", *i - alanes)),
                        None => comps.push(format!("{va}[0u]")),
                    }
                }
                writeln!(out, "{dst}={dty}({});", comps.join(",")).unwrap();
            }
            I::ExtractValue { agg, indices } => {
                if let Value::Inst(aid) = agg
                    && self.tex_color_insts.contains(&aid.index())
                    && indices.as_ref() == [0]
                {
                    writeln!(out, "{dst}=v{};", aid.index()).unwrap();
                } else if let Value::Inst(aid) = agg {
                    let agg_ty = self.module.value_ty(self.func, *agg).ok_or("agg ty")?;
                    let (leaf_ty, off) = self.agg_member_offset(agg_ty, indices)?;
                    let p = PtrAddr {
                        base: BasePtr::Agg(aid.index()),
                        byte_off: format!("{off}u"),
                    };
                    self.emit_load_at(&dst, leaf_ty, &p, out)?;
                } else {
                    return Err("unsupported compute extractvalue");
                }
            }
            I::InsertValue { agg, val, indices } => {
                let agg_ty = inst.ty;
                let (_leaf_ty, off) = self.agg_member_offset(agg_ty, indices)?;
                writeln!(out, "{dst}={};", self.val_or_agg(*agg)?).unwrap();
                let p = PtrAddr {
                    base: BasePtr::Agg(id.index()),
                    byte_off: format!("{off}u"),
                };
                self.emit_store_at(&p, *val, out)?;
            }
            I::Call(c) => match &c.callee {
                Callee::Air { op, .. } => self.emit_air_call(&dst, inst, op, &c.args, out)?,
                Callee::Llvm { op, .. } => self.emit_llvm_call(&dst, inst, op, &c.args, out)?,
                _ => return Err("unsupported compute call"),
            },
            I::Br { dest, .. } => {
                writeln!(out, "prev={bidx}u;pc={}u;", dest.index()).unwrap();
            }
            I::CondBr { c, t, f, .. } => {
                writeln!(
                    out,
                    "prev={bidx}u;pc=select({}u,{}u,{});",
                    f.index(),
                    t.index(),
                    self.val(*c)?
                )
                .unwrap();
            }
            I::Switch {
                v: val,
                default,
                cases,
                ..
            } => {
                let sv = self.val(*val)?;
                writeln!(out, "prev={bidx}u;switch({sv}){{").unwrap();
                for (cv, dest) in cases {
                    writeln!(out, "case {cv}u:{{pc={}u;}}", dest.index()).unwrap();
                }
                writeln!(out, "default:{{pc={}u;}}}}", default.index()).unwrap();
            }
            I::Ret(ret_val) => {
                self.emit_ret(*ret_val, out)?;
            }
            I::Unreachable => match &self.stage_out {
                StageOut::Void => writeln!(out, "return;").unwrap(),
                StageOut::Struct { struct_name, .. } => {
                    writeln!(out, "return {struct_name}();").unwrap();
                }
            },
        }
        Ok(())
    }

    fn format_out_value(
        &self,
        expr: &str,
        src_ty: TypeId,
        cast_kind: &str,
        target_lanes: u32,
    ) -> Result<String> {
        let (selem, slanes) = self.shape(src_ty)?;
        let is_float = matches!(selem, Type::Float | Type::Half);
        let base_expr = match (cast_kind, is_float) {
            ("i", false) => format!("bitcast<{}>({expr})", Self::signed_ty(slanes)),
            _ => expr.to_string(),
        };
        if target_lanes == slanes {
            return Ok(base_expr);
        }
        let zero = match cast_kind {
            "f" => "0.0",
            "i" => "0i",
            _ => "0u",
        };
        let one = match cast_kind {
            "f" => "1.0",
            "i" => "1i",
            _ => "1u",
        };
        let ctor = match (cast_kind, target_lanes) {
            ("f", 1) => "f32",
            ("f", 2) => "vec2f",
            ("f", 3) => "vec3f",
            ("f", 4) => "vec4f",
            ("i", 1) => "i32",
            ("i", 2) => "vec2i",
            ("i", 3) => "vec3i",
            ("i", 4) => "vec4i",
            (_, 1) => "u32",
            (_, 2) => "vec2u",
            (_, 3) => "vec3u",
            _ => "vec4u",
        };
        if target_lanes < slanes {
            let sw = ["x", "xy", "xyz"][target_lanes as usize - 1];
            Ok(format!("({base_expr}).{sw}"))
        } else {
            let mut comps = vec![base_expr];
            for l in slanes..target_lanes {
                comps.push(if l == 3 && target_lanes == 4 {
                    one.to_string()
                } else {
                    zero.to_string()
                });
            }
            Ok(format!("{ctor}({})", comps.join(",")))
        }
    }

    fn emit_ret(&self, ret_val: Option<Value>, out: &mut String) -> Result<()> {
        match &self.stage_out {
            StageOut::Void => {
                if self.uniform_cfg {
                    writeln!(out, "return;").unwrap();
                } else {
                    writeln!(out, "break;").unwrap();
                }
            }
            StageOut::Struct {
                struct_name,
                fields,
            } => {
                let v = ret_val.ok_or("missing struct ret val")?;
                let ret_ty = self.module.value_ty(self.func, v).ok_or("ret struct ty")?;
                writeln!(out, "{{var _out:{struct_name};").unwrap();
                let is_struct = matches!(self.ty(ret_ty)?, Type::Struct { .. });
                if !is_struct {
                    // Single non-struct value mapped to field 0 of struct output.
                    let expr = self.val(v)?;
                    for f in fields {
                        if f.field_idx == 0 {
                            let conv = self.format_out_value(
                                &expr,
                                ret_ty,
                                f.cast_kind,
                                f.target_lanes,
                            )?;
                            writeln!(out, "_out.{}={conv};", f.member_name).unwrap();
                        }
                    }
                } else {
                    let agg_id = match v {
                        Value::Inst(id) => Some(id.index()),
                        Value::Const(cid) => {
                            let words = self.agg_words(ret_ty).ok_or("ret const agg")?;
                            writeln!(out, "var _rc:array<u32,{words}>={};", self.literal(cid, 0)?)
                                .unwrap();
                            None
                        }
                        _ => return Err("unsupported ret struct value"),
                    };
                    for f in fields {
                        let (leaf_ty, off) = self.agg_member_offset(ret_ty, &[f.field_idx])?;
                        let tmp = format!("_rf{}", f.field_idx);
                        let wg_ty = self.wgsl_ty(leaf_ty)?.ok_or("ret field ty")?;
                        writeln!(out, "var {tmp}:{wg_ty};").unwrap();
                        if let Some(aid) = agg_id {
                            let p = PtrAddr {
                                base: BasePtr::Agg(aid),
                                byte_off: format!("{off}u"),
                            };
                            self.emit_load_at(&tmp, leaf_ty, &p, out)?;
                        } else {
                            // Zero/undef const struct return leaves _rf zero-initialized.
                        }
                        let conv =
                            self.format_out_value(&tmp, leaf_ty, f.cast_kind, f.target_lanes)?;
                        writeln!(out, "_out.{}={conv};", f.member_name).unwrap();
                    }
                }
                writeln!(out, "return _out;}}").unwrap();
            }
        }
        Ok(())
    }

    pub(super) fn emit_body(&mut self, body: &Body, out: &mut String) -> Result<()> {
        for (id, inst) in body.insts.iter() {
            if let InstKind::Alloca { ty, count, .. } = inst.kind {
                let elem_bytes = self.layout.alloc_size(ty).ok_or("alloca layout")? as usize;
                let n = self.const_u32(count).unwrap_or(1) as usize;
                let words = (elem_bytes * n).div_ceil(4).clamp(1, 256);
                self.stack_elem_bytes.insert(id.index(), elem_bytes);
                writeln!(out, "var stk{}:array<u32,{words}>;", id.index()).unwrap();
                continue;
            }
            if self.tex_color_insts.contains(&id.index()) {
                let ret_wg = match self.ty(inst.ty)? {
                    Type::Struct { fields, .. } if !fields.is_empty() => {
                        self.wgsl_ty(fields[0])?.unwrap_or_else(|| "vec4f".to_string())
                    }
                    _ => "vec4f".to_string(),
                };
                writeln!(out, "var v{}:{ret_wg};", id.index()).unwrap();
                continue;
            }
            if let Some(words) = self.agg_words(inst.ty) {
                writeln!(out, "var v{}:array<u32,{words}>;", id.index()).unwrap();
                continue;
            }
            if let Some(ty_name) = self.wgsl_ty(inst.ty)? {
                writeln!(out, "var v{}:{ty_name};", id.index()).unwrap();
            }
        }

        if body.blocks.len() == 1 {
            let blk = body.blocks.get(BlockId::new(0)).ok_or("entry block")?;
            for id in blk.inst_ids() {
                let inst = body.insts.get(id).ok_or("inst")?;
                self.emit_inst(id, inst, 0, out)?;
            }
        } else {
            let entry_is_target = body.blocks.iter().any(|(_, blk)| {
                blk.inst_ids()
                    .last()
                    .and_then(|id| body.insts.get(id))
                    .is_some_and(|i| i.kind.successors().any(|s| s.index() == 0))
            });
            let mut start_pc = 0usize;
            if !entry_is_target {
                let b0 = body.blocks.get(BlockId::new(0)).ok_or("entry block")?;
                writeln!(out, "var pc=0u;var prev=0u;var guard=0u;").unwrap();
                for id in b0.inst_ids() {
                    let inst = body.insts.get(id).ok_or("inst")?;
                    self.emit_inst(id, inst, 0, out)?;
                }
                start_pc = 1;
            } else {
                writeln!(out, "var pc=0u;var prev=0u;var guard=0u;").unwrap();
            }

            writeln!(out, "loop {{").unwrap();
            writeln!(out, "if(guard>=65536u){{break;}} guard+=1u;").unwrap();
            writeln!(out, "switch(pc){{").unwrap();

            for (bid, blk) in body.blocks.iter() {
                let bidx = bid.index();
                if bidx < start_pc {
                    continue;
                }
                writeln!(out, "case {bidx}u: {{").unwrap();
                let mut phis: Vec<(InstId, &[(Value, BlockId)], String)> = Vec::new();
                for id in blk.inst_ids() {
                    let inst = body.insts.get(id).ok_or("inst")?;
                    if let InstKind::Phi { incoming, .. } = &inst.kind {
                        if let Some(words) = self.agg_words(inst.ty) {
                            phis.push((id, incoming, format!("array<u32,{words}>")));
                        } else if let Some(ty_name) = self.wgsl_ty(inst.ty)? {
                            phis.push((id, incoming, ty_name));
                        }
                    } else {
                        break;
                    }
                }
                for (pi, (_, incoming, ty_name)) in phis.iter().enumerate() {
                    writeln!(out, "var _phi{pi}:{ty_name};").unwrap();
                    for (i, (v, from)) in incoming.iter().enumerate() {
                        let kw = if i == 0 { "if" } else { "else if" };
                        writeln!(
                            out,
                            "{kw}(prev=={}u){{_phi{pi}={};}}",
                            from.index(),
                            self.val_or_agg(*v)?
                        )
                        .unwrap();
                    }
                }
                for (pi, (id, _, _)) in phis.iter().enumerate() {
                    writeln!(out, "v{}=_phi{pi};", id.index()).unwrap();
                }
                for id in blk.inst_ids() {
                    let inst = body.insts.get(id).ok_or("inst")?;
                    if matches!(inst.kind, InstKind::Phi { .. }) {
                        continue;
                    }
                    self.emit_inst(id, inst, bidx, out)?;
                }
                writeln!(out, "}}").unwrap();
            }
            writeln!(out, "default: {{ break; }}").unwrap();
            writeln!(out, "}}").unwrap();
            writeln!(out, "}}").unwrap();
            match &self.stage_out {
                StageOut::Void => {}
                StageOut::Struct { struct_name, .. } => {
                    writeln!(out, "return {struct_name}();").unwrap();
                }
            }
        }
        Ok(())
    }

    fn emit_llvm_call(
        &self,
        dst: &str,
        inst: &Inst,
        op: &LlvmIntrinsic,
        args: &[Value],
        out: &mut String,
    ) -> Result<()> {
        match op {
            LlvmIntrinsic::Float { op: fop, ty } => {
                let av: Result<Vec<_>> = args.iter().map(|a| self.val(*a)).collect();
                let av = av?;
                let lanes = ty.lanes;
                let ft = Self::float_ty(lanes);
                let ut = Self::unsigned_ty(lanes);
                let expr = match fop {
                    LlvmFloatOp::FMulAdd | LlvmFloatOp::Fma => {
                        format!("fma({},{},{})", av[0], av[1], av[2])
                    }
                    LlvmFloatOp::FAbs => format!("abs({})", av[0]),
                    LlvmFloatOp::MinNum => format!("min({},{})", av[0], av[1]),
                    LlvmFloatOp::MaxNum => format!("max({},{})", av[0], av[1]),
                    LlvmFloatOp::Exp2 => format!("exp2({})", av[0]),
                    LlvmFloatOp::Log2 => format!("log2({})", av[0]),
                    LlvmFloatOp::Sqrt => format!("sqrt({})", av[0]),
                    LlvmFloatOp::CopySign => format!(
                        "bitcast<{ft}>((bitcast<{ut}>({})&{})|(bitcast<{ut}>({})&{}))",
                        av[0],
                        Self::u_splat(lanes, "2147483647u"),
                        av[1],
                        Self::u_splat(lanes, "2147483648u")
                    ),
                };
                writeln!(out, "{dst}={expr};").unwrap();
            }
            LlvmIntrinsic::Int { op: iop, ty } => {
                let av: Result<Vec<_>> = args.iter().map(|a| self.val(*a)).collect();
                let av = av?;
                let lanes = ty.lanes;
                let st = Self::signed_ty(lanes);
                let ut = Self::unsigned_ty(lanes);
                let expr = match iop {
                    LlvmIntOp::SMax => format!(
                        "bitcast<{ut}>(max(bitcast<{st}>({}),bitcast<{st}>({})))",
                        av[0], av[1]
                    ),
                    LlvmIntOp::SMin => format!(
                        "bitcast<{ut}>(min(bitcast<{st}>({}),bitcast<{st}>({})))",
                        av[0], av[1]
                    ),
                    LlvmIntOp::UMax => format!("max({},{})", av[0], av[1]),
                    LlvmIntOp::UMin => format!("min({},{})", av[0], av[1]),
                    LlvmIntOp::Ctpop => format!("countOneBits({})", av[0]),
                    LlvmIntOp::BitReverse => format!("reverseBits({})", av[0]),
                    LlvmIntOp::Bswap => {
                        let a = &av[0];
                        match ty.elem {
                            Elem::I16 => format!("((({a}&255u)<<8u)|(({a}>>8u)&255u))"),
                            _ => format!(
                                "((({a}&255u)<<24u)|(({a}&65280u)<<8u)|(({a}>>8u)&65280u)|(({a}>>24u)&255u))"
                            ),
                        }
                    }
                    LlvmIntOp::Fshl => {
                        let s = Self::u_splat(lanes, "31u");
                        let c32 = Self::u_splat(lanes, "32u");
                        format!(
                            "(({}<<({}&{s}))|({}>>(({c32}-({}&{s}))&{s})))",
                            av[0], av[2], av[1], av[2]
                        )
                    }
                    LlvmIntOp::Fshr => {
                        let s = Self::u_splat(lanes, "31u");
                        let c32 = Self::u_splat(lanes, "32u");
                        format!(
                            "(({}>>({}&{s}))|({}<<(({c32}-({}&{s}))&{s})))",
                            av[1], av[2], av[0], av[2]
                        )
                    }
                    LlvmIntOp::UAddSat => format!(
                        "select({a}+{b},{max},({a}+{b})<{a})",
                        a = av[0],
                        b = av[1],
                        max = Self::u_splat(lanes, "4294967295u")
                    ),
                    LlvmIntOp::USubSat => format!(
                        "select({z},{a}-{b},{a}>={b})",
                        a = av[0],
                        b = av[1],
                        z = Self::u_splat(lanes, "0u")
                    ),
                    LlvmIntOp::SAddSat | LlvmIntOp::SSubSat => {
                        return Err("unsupported compute sat op");
                    }
                };
                writeln!(out, "{dst}={expr};").unwrap();
            }
            LlvmIntrinsic::Abs { ty, .. } => {
                let a = self.val(*args.first().ok_or("abs arg")?)?;
                let st = Self::signed_ty(ty.lanes);
                let ut = Self::unsigned_ty(ty.lanes);
                writeln!(out, "{dst}=bitcast<{ut}>(abs(bitcast<{st}>({a})));").unwrap();
            }
            LlvmIntrinsic::Ctlz { ty, .. } => {
                let a = self.val(*args.first().ok_or("ctlz arg")?)?;
                let adj = match ty.elem {
                    Elem::I8 => 24u32,
                    Elem::I16 => 16u32,
                    _ => 0u32,
                };
                if adj == 0 {
                    writeln!(out, "{dst}=countLeadingZeros({a});").unwrap();
                } else {
                    writeln!(
                        out,
                        "{dst}=(countLeadingZeros({a})-{});",
                        Self::u_splat(ty.lanes, &format!("{adj}u"))
                    )
                    .unwrap();
                }
            }
            LlvmIntrinsic::Cttz { .. } => {
                let a = self.val(*args.first().ok_or("cttz arg")?)?;
                writeln!(out, "{dst}=countTrailingZeros({a});").unwrap();
            }
            LlvmIntrinsic::Memcpy { .. } | LlvmIntrinsic::Memmove { .. } => {
                let dp = self.ptr_of(*args.first().ok_or("memcpy dst")?)?;
                let sp = self.ptr_of(*args.get(1).ok_or("memcpy src")?)?;
                let len = self.val(*args.get(2).ok_or("memcpy len")?)?;
                writeln!(
                    out,
                    "{{let _dbo={};let _sbo={};let _len=min({len},4096u);\
for(var _bi=0u;_bi<_len;_bi++){{let _sb=_sbo+_bi;\
let _bt=({}>>((_sb&3u)*8u))&255u;",
                    dp.byte_off,
                    sp.byte_off,
                    self.rd_word(&sp.base, "_sb>>2u")
                )
                .unwrap();
                self.emit_rmw_bits(&dp.base, "_dbo+_bi", 255, "_bt", out);
                writeln!(out, "}}}}").unwrap();
            }
            LlvmIntrinsic::Memset { .. } => {
                let dp = self.ptr_of(*args.first().ok_or("memset dst")?)?;
                let bv = self.val(*args.get(1).ok_or("memset val")?)?;
                let len = self.val(*args.get(2).ok_or("memset len")?)?;
                writeln!(
                    out,
                    "{{let _dbo={};let _bv=({bv})&255u;let _len=min({len},4096u);\
for(var _bi=0u;_bi<_len;_bi++){{",
                    dp.byte_off
                )
                .unwrap();
                self.emit_rmw_bits(&dp.base, "_dbo+_bi", 255, "_bv", out);
                writeln!(out, "}}}}").unwrap();
            }
            _ => {
                let _ = inst;
                return Err("unsupported compute llvm intrinsic");
            }
        }
        Ok(())
    }

    fn emit_air_call(
        &self,
        dst: &str,
        inst: &Inst,
        op: &A,
        args: &[Value],
        out: &mut String,
    ) -> Result<()> {
        match op {
            A::Sampler(_) => {
                // air.get_read_sampler() is an opaque handle for texture read.
            }
            A::Sync(_) => {
                writeln!(out, "workgroupBarrier();").unwrap();
            }
            A::Atomic(at) => {
                self.emit_air_atomic(dst, inst, at, args, out)?;
            }
            A::Coherent(ch) => match ch.kind {
                AccessKind::Load => {
                    let ptr = *args.first().ok_or("coherent load ptr")?;
                    self.emit_load(dst, inst.ty, ptr, out)?;
                }
                AccessKind::Store => {
                    let val = *args.first().ok_or("coherent store val")?;
                    let ptr = *args.get(1).ok_or("coherent store ptr")?;
                    self.emit_store(ptr, val, out)?;
                }
            },
            A::Math(m) => {
                if m.f == M::SinCos {
                    let x = self.val(*args.first().ok_or("sincos x")?)?;
                    let cos_ptr = *args.get(1).ok_or("sincos ptr")?;
                    let cp = self.ptr_of(cos_ptr)?;
                    let (_, lanes) = self.shape(inst.ty)?;
                    let tmp_ty = if lanes == 1 {
                        "f32".to_string()
                    } else {
                        format!("vec{lanes}f")
                    };
                    writeln!(out, "{{let _sc_x={x};let _sc_c:{tmp_ty}=cos(_sc_x);").unwrap();
                    let swiz = ["x", "y", "z", "w"];
                    if lanes == 1 {
                        self.emit_wr_word(
                            &cp.base,
                            &format!("({})>>2u", cp.byte_off),
                            "bitcast<u32>(_sc_c)",
                            out,
                        );
                    } else {
                        for i in 0..lanes as usize {
                            self.emit_wr_word(
                                &cp.base,
                                &format!("(({})>>2u)+{i}u", cp.byte_off),
                                &format!("bitcast<u32>(_sc_c.{})", swiz[i]),
                                out,
                            );
                        }
                    }
                    writeln!(out, "{dst}=sin(_sc_x);}}").unwrap();
                    return Ok(());
                }
                let av: Result<Vec<_>> = args.iter().map(|a| self.val(*a)).collect();
                let av = av?;
                let lanes = m.ty.lanes;
                let st = Self::signed_ty(lanes);
                let ut = Self::unsigned_ty(lanes);
                let expr = match m.f {
                    M::Sin => format!("sin({})", av[0]),
                    M::Cos => format!("cos({})", av[0]),
                    M::Tan => format!("tan({})", av[0]),
                    M::Asin => format!("asin({})", av[0]),
                    M::Acos => format!("acos({})", av[0]),
                    M::Atan => format!("atan({})", av[0]),
                    M::Atan2 => format!("atan2({},{})", av[0], av[1]),
                    M::Sinh => format!("sinh({})", av[0]),
                    M::Cosh => format!("cosh({})", av[0]),
                    M::Tanh => format!("tanh({})", av[0]),
                    M::Asinh => format!("asinh({})", av[0]),
                    M::Acosh => format!("acosh({})", av[0]),
                    M::Atanh => format!("atanh({})", av[0]),
                    M::SinPi => format!("sin({}*3.14159265359)", av[0]),
                    M::CosPi => format!("cos({}*3.14159265359)", av[0]),
                    M::TanPi => format!("tan({}*3.14159265359)", av[0]),
                    M::Exp => format!("exp({})", av[0]),
                    M::Exp2 => format!("exp2({})", av[0]),
                    M::Exp10 => format!("pow({},{})", Self::f_splat(lanes, "10.0"), av[0]),
                    M::Log => format!("log({})", av[0]),
                    M::Log2 => format!("log2({})", av[0]),
                    M::Log10 => format!("(log2({})*0.3010299956639812)", av[0]),
                    M::Pow | M::Powr => format!("pow({},{})", av[0], av[1]),
                    M::Fmod => format!("({0}-{1}*trunc({0}/{1}))", av[0], av[1]),
                    M::Sqrt => format!("sqrt({})", av[0]),
                    M::Rsqrt => format!("inverseSqrt({})", av[0]),
                    M::Fabs => format!("abs({})", av[0]),
                    M::Abs(Sign::Signed) => format!("bitcast<{ut}>(abs(bitcast<{st}>({})))", av[0]),
                    M::Abs(Sign::Unsigned) => av[0].clone(),
                    M::AbsDiff(Sign::Unsigned) => {
                        format!("(max({0},{1})-min({0},{1}))", av[0], av[1])
                    }
                    M::AbsDiff(Sign::Signed) => format!(
                        "bitcast<{ut}>(max(bitcast<{st}>({0}),bitcast<{st}>({1}))-min(bitcast<{st}>({0}),bitcast<{st}>({1})))",
                        av[0], av[1]
                    ),
                    M::Floor => format!("floor({})", av[0]),
                    M::Ceil => format!("ceil({})", av[0]),
                    M::Trunc => format!("trunc({})", av[0]),
                    M::Rint | M::Round => format!("round({})", av[0]),
                    M::Fract => format!("fract({})", av[0]),
                    M::Fma => format!("fma({},{},{})", av[0], av[1], av[2]),
                    M::Mad => format!("({}*{}+{})", av[0], av[1], av[2]),
                    M::FMin | M::Min | M::IMin(Sign::Unsigned) => {
                        format!("min({},{})", av[0], av[1])
                    }
                    M::FMax | M::Max | M::IMax(Sign::Unsigned) => {
                        format!("max({},{})", av[0], av[1])
                    }
                    M::FMin3 | M::IMin3(Sign::Unsigned) => {
                        format!("min(min({},{}),{})", av[0], av[1], av[2])
                    }
                    M::FMax3 | M::IMax3(Sign::Unsigned) => {
                        format!("max(max({},{}),{})", av[0], av[1], av[2])
                    }
                    M::FMedian3 | M::IMedian3(Sign::Unsigned) => format!(
                        "max(min({0},{1}),min(max({0},{1}),{2}))",
                        av[0], av[1], av[2]
                    ),
                    M::IMin(Sign::Signed) => format!(
                        "bitcast<{ut}>(min(bitcast<{st}>({}),bitcast<{st}>({})))",
                        av[0], av[1]
                    ),
                    M::IMax(Sign::Signed) => format!(
                        "bitcast<{ut}>(max(bitcast<{st}>({}),bitcast<{st}>({})))",
                        av[0], av[1]
                    ),
                    M::IMin3(Sign::Signed) => format!(
                        "bitcast<{ut}>(min(min(bitcast<{st}>({}),bitcast<{st}>({})),bitcast<{st}>({})))",
                        av[0], av[1], av[2]
                    ),
                    M::IMax3(Sign::Signed) => format!(
                        "bitcast<{ut}>(max(max(bitcast<{st}>({}),bitcast<{st}>({})),bitcast<{st}>({})))",
                        av[0], av[1], av[2]
                    ),
                    M::IMedian3(Sign::Signed) => format!(
                        "bitcast<{ut}>(max(min(bitcast<{st}>({0}),bitcast<{st}>({1})),min(max(bitcast<{st}>({0}),bitcast<{st}>({1})),bitcast<{st}>({2}))))",
                        av[0], av[1], av[2]
                    ),
                    M::Clamp | M::IClamp(Sign::Unsigned) => {
                        format!("clamp({},{},{})", av[0], av[1], av[2])
                    }
                    M::IClamp(Sign::Signed) => format!(
                        "bitcast<{ut}>(clamp(bitcast<{st}>({}),bitcast<{st}>({}),bitcast<{st}>({})))",
                        av[0], av[1], av[2]
                    ),
                    M::Saturate => format!("saturate({})", av[0]),
                    M::Mix => format!("mix({},{},{})", av[0], av[1], av[2]),
                    M::FSign => format!("sign({})", av[0]),
                    M::Dot => format!("dot({},{})", av[0], av[1]),
                    M::Ldexp => format!("ldexp({},bitcast<{st}>({}))", av[0], av[1]),
                    M::Popcount => format!("countOneBits({})", av[0]),
                    M::ReverseBits => format!("reverseBits({})", av[0]),
                    M::Clz { .. } => {
                        let adj = match m.ty.elem {
                            Elem::I8 => 24u32,
                            Elem::I16 => 16u32,
                            _ => 0u32,
                        };
                        if adj == 0 {
                            format!("countLeadingZeros({})", av[0])
                        } else {
                            format!(
                                "(countLeadingZeros({})-{})",
                                av[0],
                                Self::u_splat(lanes, &format!("{adj}u"))
                            )
                        }
                    }
                    M::Ctz { .. } => format!("countTrailingZeros({})", av[0]),
                    M::Rotate => {
                        let s = Self::u_splat(lanes, "31u");
                        let c32 = Self::u_splat(lanes, "32u");
                        format!(
                            "(({0}<<({1}&{s}))|({0}>>(({c32}-({1}&{s}))&{s})))",
                            av[0], av[1]
                        )
                    }
                    M::Bswap => {
                        let a = &av[0];
                        match m.ty.elem {
                            Elem::I16 => format!("((({a}&255u)<<8u)|(({a}>>8u)&255u))"),
                            _ => format!(
                                "((({a}&255u)<<24u)|(({a}&65280u)<<8u)|(({a}>>8u)&65280u)|(({a}>>24u)&255u))"
                            ),
                        }
                    }
                    M::ExtractBits(Sign::Unsigned) => {
                        format!("extractBits({},{},{})", av[0], av[1], av[2])
                    }
                    M::ExtractBits(Sign::Signed) => format!(
                        "bitcast<{ut}>(extractBits(bitcast<{st}>({}),{},{}))",
                        av[0], av[1], av[2]
                    ),
                    M::InsertBits(_) => {
                        format!("insertBits({},{},{},{})", av[0], av[1], av[2], av[3])
                    }
                    _ => return Err("unsupported compute math"),
                };
                writeln!(out, "{dst}={expr};").unwrap();
            }
            A::Convert(d) if args.len() == 1 => {
                let x = self.val(args[0])?;
                let dty = self.wgsl_ty(inst.ty)?.ok_or("conv ty")?;
                let lanes = d.dst.lanes;
                let st = Self::signed_ty(lanes);
                let expr = match (d.src.elem, d.dst.elem, d.src_kind, d.dst_kind) {
                    (Elem::F16 | Elem::F32, Elem::F16 | Elem::F32, _, _) => x,
                    (Elem::I1, Elem::I8 | Elem::I16 | Elem::I32 | Elem::I64, _, _) => format!(
                        "select({},{},{x})",
                        Self::u_splat(lanes, "0u"),
                        Self::u_splat(lanes, "1u")
                    ),
                    (Elem::I8 | Elem::I16 | Elem::I32 | Elem::I64, Elem::I1, _, _) => format!(
                        "({x}!={})",
                        Self::u_splat(lanes, "0u")
                    ),
                    (Elem::I8 | Elem::I16 | Elem::I32 | Elem::I64, Elem::I8, _, _) => {
                        format!("({x}&{})", Self::u_splat(lanes, "255u"))
                    }
                    (Elem::I8 | Elem::I16 | Elem::I32 | Elem::I64, Elem::I16, NumKind::Signed, _)
                        if d.src.elem == Elem::I8 =>
                    {
                        let sh = Self::u_splat(lanes, "24u");
                        let ut = Self::unsigned_ty(lanes);
                        format!(
                            "(bitcast<{ut}>((bitcast<{st}>({x})<<{sh})>>{sh})&{})",
                            Self::u_splat(lanes, "65535u")
                        )
                    }
                    (Elem::I8 | Elem::I16 | Elem::I32 | Elem::I64, Elem::I16, _, _) => {
                        format!("({x}&{})", Self::u_splat(lanes, "65535u"))
                    }
                    (Elem::I8, Elem::I32 | Elem::I64, NumKind::Signed, _) => {
                        let sh = Self::u_splat(lanes, "24u");
                        let ut = Self::unsigned_ty(lanes);
                        format!("bitcast<{ut}>((bitcast<{st}>({x})<<{sh})>>{sh})")
                    }
                    (Elem::I16, Elem::I32 | Elem::I64, NumKind::Signed, _) => {
                        let sh = Self::u_splat(lanes, "16u");
                        let ut = Self::unsigned_ty(lanes);
                        format!("bitcast<{ut}>((bitcast<{st}>({x})<<{sh})>>{sh})")
                    }
                    (
                        Elem::I8 | Elem::I16 | Elem::I32 | Elem::I64,
                        Elem::I32 | Elem::I64,
                        _,
                        _,
                    ) => x,
                    (
                        Elem::I8 | Elem::I16 | Elem::I32 | Elem::I64,
                        Elem::F16 | Elem::F32,
                        NumKind::Unsigned,
                        _,
                    ) => format!("{dty}({x})"),
                    (
                        Elem::I8 | Elem::I16 | Elem::I32 | Elem::I64,
                        Elem::F16 | Elem::F32,
                        NumKind::Signed,
                        _,
                    ) => match d.src.elem {
                        Elem::I8 => {
                            let sh = Self::u_splat(lanes, "24u");
                            format!("{dty}((bitcast<{st}>({x})<<{sh})>>{sh})")
                        }
                        Elem::I16 => {
                            let sh = Self::u_splat(lanes, "16u");
                            format!("{dty}((bitcast<{st}>({x})<<{sh})>>{sh})")
                        }
                        _ => format!("{dty}(bitcast<{st}>({x}))"),
                    },
                    (
                        Elem::F16 | Elem::F32,
                        Elem::I8 | Elem::I16 | Elem::I32 | Elem::I64,
                        _,
                        NumKind::Unsigned,
                    ) => {
                        let base = format!("{dty}({x})");
                        match d.dst.elem {
                            Elem::I8 => format!("({base}&{})", Self::u_splat(lanes, "255u")),
                            Elem::I16 => format!("({base}&{})", Self::u_splat(lanes, "65535u")),
                            _ => base,
                        }
                    }
                    (
                        Elem::F16 | Elem::F32,
                        Elem::I8 | Elem::I16 | Elem::I32 | Elem::I64,
                        _,
                        NumKind::Signed,
                    ) => {
                        let base = format!("bitcast<{dty}>({st}({x}))");
                        match d.dst.elem {
                            Elem::I8 => format!("({base}&{})", Self::u_splat(lanes, "255u")),
                            Elem::I16 => format!("({base}&{})", Self::u_splat(lanes, "65535u")),
                            _ => base,
                        }
                    }
                    _ => return Err("unsupported compute convert"),
                };
                writeln!(out, "{dst}={expr};").unwrap();
            }
            A::BoolReduce(br) if args.len() == 1 => {
                let f = if br.all { "all" } else { "any" };
                writeln!(out, "{dst}={f}({});", self.val(args[0])?).unwrap();
            }
            A::Pack(p) if args.len() == 1 => {
                let x = self.val(args[0])?;
                let expr = match (p.dir, p.format) {
                    (PackDir::Pack, PackFormat::Unorm4x8) => format!("pack4x8unorm({x})"),
                    (PackDir::Unpack, PackFormat::Unorm4x8) => format!("unpack4x8unorm({x})"),
                    (PackDir::Pack, PackFormat::Snorm4x8) => format!("pack4x8snorm({x})"),
                    (PackDir::Unpack, PackFormat::Snorm4x8) => format!("unpack4x8snorm({x})"),
                    (PackDir::Pack, PackFormat::Unorm2x16) => format!("pack2x16unorm({x})"),
                    (PackDir::Unpack, PackFormat::Unorm2x16) => format!("unpack2x16unorm({x})"),
                    (PackDir::Pack, PackFormat::Snorm2x16) => format!("pack2x16snorm({x})"),
                    (PackDir::Unpack, PackFormat::Snorm2x16) => format!("unpack2x16snorm({x})"),
                    _ => return Err("unsupported compute pack"),
                };
                writeln!(out, "{dst}={expr};").unwrap();
            }
            A::Fragment(f) => match f {
                Fragment::Discard if self.stage == StageKind::Fragment => {
                    writeln!(out, "discard;").unwrap();
                }
                Fragment::IsHelperThread if self.stage == StageKind::Fragment => {
                    writeln!(out, "{dst}=false;").unwrap();
                }
                _ => return Err("unsupported fragment intrinsic"),
            },
            A::Derivative(d) => {
                if self.stage != StageKind::Fragment {
                    return Err("derivative outside fragment");
                }
                let x = self.val(*args.first().ok_or("deriv arg")?)?;
                let dfn = match d.op {
                    DerivativeOp::Dfdx => "dpdx",
                    DerivativeOp::Dfdy => "dpdy",
                    DerivativeOp::Fwidth => "fwidth",
                };
                if self.uniform_cfg {
                    writeln!(out, "{dst}={dfn}({x});").unwrap();
                } else {
                    // Inside non-uniform loop/switch CFG, WGSL forbids derivatives.
                    let (_, lanes) = self.shape(inst.ty)?;
                    writeln!(out, "{dst}={};", Self::f_splat(lanes, "0.0")).unwrap();
                }
            }
            A::Texture(t) => {
                self.emit_tex_call(dst, inst, t, args, out)?;
            }
            _ => return Err("unsupported compute intrinsic"),
        }
        Ok(())
    }

    fn resolve_sampler(&self, v: Value) -> Result<String> {
        match v {
            Value::Arg(sa) => match self.arg_map.get(&sa.index()) {
                Some(ArgBinding::Sampler { slot }) => Ok(format!("{}{slot}", self.smp_prefix)),
                _ => Err("bad sampler"),
            },
            Value::Const(cid) => {
                let c = self.module.consts().get(cid).ok_or("sampler const")?;
                match &c.value {
                    Const::GlobalAddr(gid) => self
                        .static_samplers
                        .get(&gid.index())
                        .cloned()
                        .ok_or("unknown static sampler"),
                    _ => Err("unsupported sampler const"),
                }
            }
            _ => Err("indirect sampler"),
        }
    }

    fn emit_tex_call(
        &self,
        dst: &str,
        inst: &Inst,
        t: &air::intrinsics::Texture,
        args: &[Value],
        out: &mut String,
    ) -> Result<()> {
        let Value::Arg(ta) = args.first().copied().ok_or("tex arg")? else {
            return Err("indirect tex");
        };
        let binding = self.arg_map.get(&ta.index()).ok_or("unknown tex")?;
        let layout = t.layout();
        let role_arg = |wanted: TexRole| -> Option<Value> {
            layout.index(wanted).and_then(|i| args.get(i).copied())
        };
        let shape: ImageShape = t.image;
        match (&t.op, binding) {
            (TexOp::Write, ArgBinding::WriteTex { slot }) => {
                let coord = self.val(role_arg(TexRole::Coord).ok_or("write coord")?)?;
                let color = self.val(role_arg(TexRole::Value).ok_or("write val")?)?;
                match shape.dim {
                    ImageDim::D2 if !shape.array => {
                        writeln!(
                            out,
                            "if(all(vec2u({coord})<textureDimensions(stex{slot}))){{textureStore(stex{slot},vec2u({coord}),{color});}}"
                        )
                        .unwrap();
                    }
                    _ => return Err("unsupported write tex dim"),
                }
            }
            (TexOp::Read, ArgBinding::ReadTex { slot }) => {
                let tname = format!("{}{slot}", self.tex_prefix);
                let coord = self.val(role_arg(TexRole::Coord).ok_or("read coord")?)?;
                let layer = role_arg(TexRole::Layer).map(|v| self.val(v)).transpose()?;
                let lod = role_arg(TexRole::Lod)
                    .map(|v| self.val(v))
                    .transpose()?
                    .unwrap_or_else(|| "0u".to_string());
                let sample = role_arg(TexRole::SampleIndex)
                    .map(|v| self.val(v))
                    .transpose()?
                    .unwrap_or_else(|| "0u".to_string());
                let raw = match (shape.dim, shape.array, shape.ms) {
                    (ImageDim::D1, false, false) => {
                        format!("textureLoad({tname},i32({coord}),i32({lod}))")
                    }
                    (ImageDim::D2, false, false) => {
                        format!("textureLoad({tname},vec2i({coord}),i32({lod}))")
                    }
                    (ImageDim::D2, true, false) => {
                        let l = layer.unwrap_or_else(|| "0u".to_string());
                        format!("textureLoad({tname},vec2i({coord}),i32({l}),i32({lod}))")
                    }
                    (ImageDim::D2, false, true) => {
                        format!("textureLoad({tname},vec2i({coord}),i32({sample}))")
                    }
                    (ImageDim::D3, false, false) => {
                        format!("textureLoad({tname},vec3i({coord}),i32({lod}))")
                    }
                    _ => return Err("unsupported read tex dim"),
                };
                let dst_is_u = matches!(
                    t.texel.map(|x| x.ty.elem),
                    Some(Elem::I32 | Elem::I16 | Elem::I8)
                );
                let dst_signed = t.texel.and_then(|x| x.sign) == Some(Sign::Signed);
                if dst_is_u && dst_signed {
                    writeln!(out, "{dst}=bitcast<vec4u>({raw});").unwrap();
                } else {
                    writeln!(out, "{dst}={raw};").unwrap();
                }
            }
            (
                TexOp::Sample {
                    compare,
                    lod: lod_mode,
                    ..
                },
                ArgBinding::ReadTex { slot },
            ) => {
                let tname = format!("{}{slot}", self.tex_prefix);
                let sname = self.resolve_sampler(role_arg(TexRole::Sampler).ok_or("smp")?)?;
                let coord = self.val(role_arg(TexRole::Coord).ok_or("sample coord")?)?;
                let layer = role_arg(TexRole::Layer).map(|v| self.val(v)).transpose()?;
                let lod_val = role_arg(TexRole::LodValue).map(|v| self.val(v)).transpose()?;
                let cmp_ref = role_arg(TexRole::CompareRef).map(|v| self.val(v)).transpose()?;
                let can_implicit =
                    self.stage == StageKind::Fragment && self.uniform_cfg && !shape.depth;
                let expr = if *compare {
                    let rf = cmp_ref.ok_or("compare ref")?;
                    match (shape.dim, shape.array) {
                        (ImageDim::D2, false) => {
                            format!("textureSampleCompareLevel({tname},{sname},{coord},{rf})")
                        }
                        (ImageDim::D2, true) => {
                            let l = layer.unwrap_or_else(|| "0u".to_string());
                            format!(
                                "textureSampleCompareLevel({tname},{sname},{coord},i32({l}),{rf})"
                            )
                        }
                        (ImageDim::Cube, false) => {
                            format!("textureSampleCompareLevel({tname},{sname},{coord},{rf})")
                        }
                        _ => return Err("unsupported compare sample dim"),
                    }
                } else if shape.depth {
                    let lv = lod_val.unwrap_or_else(|| "0.0".to_string());
                    match (shape.dim, shape.array) {
                        (ImageDim::D2, false) => {
                            format!("textureSampleLevel({tname},{sname},{coord},i32({lv}))")
                        }
                        (ImageDim::D2, true) => {
                            let l = layer.unwrap_or_else(|| "0u".to_string());
                            format!(
                                "textureSampleLevel({tname},{sname},{coord},i32({l}),i32({lv}))"
                            )
                        }
                        (ImageDim::Cube, false) => {
                            format!("textureSampleLevel({tname},{sname},{coord},i32({lv}))")
                        }
                        _ => return Err("unsupported depth sample dim"),
                    }
                } else {
                    let is_zero_bias = *lod_mode == LodMode::Bias
                        && role_arg(TexRole::LodValue)
                            .and_then(|v| match v {
                                Value::Const(cid) => self.module.consts().get(cid).map(|c| {
                                    matches!(c.value, Const::Float(0) | Const::Null)
                                }),
                                _ => None,
                            })
                            .unwrap_or(false);
                    let lv = lod_val.unwrap_or_else(|| "0.0".to_string());
                    match (shape.dim, shape.array) {
                        (ImageDim::D1, false) => {
                            if can_implicit && is_zero_bias {
                                format!("textureSample({tname},{sname},{coord})")
                            } else {
                                // WebGPU has no textureSampleLevel for 1D; use textureSample in frag or clamp to load.
                                format!("textureSample({tname},{sname},{coord})")
                            }
                        }
                        (ImageDim::D2, false) => {
                            if can_implicit && is_zero_bias {
                                format!("textureSample({tname},{sname},{coord})")
                            } else if can_implicit && *lod_mode == LodMode::Bias {
                                format!("textureSampleBias({tname},{sname},{coord},{lv})")
                            } else {
                                format!("textureSampleLevel({tname},{sname},{coord},{lv})")
                            }
                        }
                        (ImageDim::D2, true) => {
                            let l = layer.unwrap_or_else(|| "0u".to_string());
                            if can_implicit && is_zero_bias {
                                format!("textureSample({tname},{sname},{coord},i32({l}))")
                            } else if can_implicit && *lod_mode == LodMode::Bias {
                                format!("textureSampleBias({tname},{sname},{coord},i32({l}),{lv})")
                            } else {
                                format!("textureSampleLevel({tname},{sname},{coord},i32({l}),{lv})")
                            }
                        }
                        (ImageDim::D3 | ImageDim::Cube, false) => {
                            if can_implicit && is_zero_bias {
                                format!("textureSample({tname},{sname},{coord})")
                            } else if can_implicit && *lod_mode == LodMode::Bias {
                                format!("textureSampleBias({tname},{sname},{coord},{lv})")
                            } else {
                                format!("textureSampleLevel({tname},{sname},{coord},{lv})")
                            }
                        }
                        (ImageDim::Cube, true) => {
                            let l = layer.unwrap_or_else(|| "0u".to_string());
                            if can_implicit && is_zero_bias {
                                format!("textureSample({tname},{sname},{coord},i32({l}))")
                            } else if can_implicit && *lod_mode == LodMode::Bias {
                                format!("textureSampleBias({tname},{sname},{coord},i32({l}),{lv})")
                            } else {
                                format!("textureSampleLevel({tname},{sname},{coord},i32({l}),{lv})")
                            }
                        }
                        _ => return Err("unsupported sample dim"),
                    }
                };
                writeln!(out, "{dst}={expr};").unwrap();
            }
            (TexOp::SampleGrad { compare: false, .. }, ArgBinding::ReadTex { slot }) => {
                let tname = format!("{}{slot}", self.tex_prefix);
                let sname = self.resolve_sampler(role_arg(TexRole::Sampler).ok_or("smp")?)?;
                let coord = self.val(role_arg(TexRole::Coord).ok_or("grad coord")?)?;
                let dpdx = self.val(role_arg(TexRole::Dpdx).ok_or("grad dpdx")?)?;
                let dpdy = self.val(role_arg(TexRole::Dpdy).ok_or("grad dpdy")?)?;
                let layer = role_arg(TexRole::Layer).map(|v| self.val(v)).transpose()?;
                let expr = match (shape.dim, shape.array) {
                    (ImageDim::D2 | ImageDim::D3 | ImageDim::Cube, false) => {
                        format!("textureSampleGrad({tname},{sname},{coord},{dpdx},{dpdy})")
                    }
                    (ImageDim::D2 | ImageDim::Cube, true) => {
                        let l = layer.unwrap_or_else(|| "0u".to_string());
                        format!(
                            "textureSampleGrad({tname},{sname},{coord},i32({l}),{dpdx},{dpdy})"
                        )
                    }
                    _ => return Err("unsupported grad dim"),
                };
                writeln!(out, "{dst}={expr};").unwrap();
            }
            (
                TexOp::Gather {
                    component,
                    compare: false,
                    ..
                },
                ArgBinding::ReadTex { slot },
            ) => {
                let tname = format!("{}{slot}", self.tex_prefix);
                let sname = self.resolve_sampler(role_arg(TexRole::Sampler).ok_or("smp")?)?;
                let coord = self.val(role_arg(TexRole::Coord).ok_or("gather coord")?)?;
                let layer = role_arg(TexRole::Layer).map(|v| self.val(v)).transpose()?;
                let comp = match component {
                    Some(air::intrinsics::Component::X) => 0,
                    Some(air::intrinsics::Component::Y) => 1,
                    Some(air::intrinsics::Component::Z) => 2,
                    Some(air::intrinsics::Component::W) => 3,
                    None => 0,
                };
                let expr = if shape.depth {
                    match (shape.dim, shape.array) {
                        (ImageDim::D2 | ImageDim::Cube, false) => {
                            format!("textureGather({tname},{sname},{coord})")
                        }
                        (ImageDim::D2 | ImageDim::Cube, true) => {
                            let l = layer.unwrap_or_else(|| "0u".to_string());
                            format!("textureGather({tname},{sname},{coord},i32({l}))")
                        }
                        _ => return Err("unsupported gather depth dim"),
                    }
                } else {
                    match (shape.dim, shape.array) {
                        (ImageDim::D2 | ImageDim::Cube, false) => {
                            format!("textureGather({comp},{tname},{sname},{coord})")
                        }
                        (ImageDim::D2 | ImageDim::Cube, true) => {
                            let l = layer.unwrap_or_else(|| "0u".to_string());
                            format!("textureGather({comp},{tname},{sname},{coord},i32({l}))")
                        }
                        _ => return Err("unsupported gather dim"),
                    }
                };
                writeln!(out, "{dst}={expr};").unwrap();
            }
            (TexOp::Query(q), ArgBinding::ReadTex { slot }) => {
                let tname = format!("{}{slot}", self.tex_prefix);
                let expr = match q {
                    Query::Width => {
                        if shape.dim == ImageDim::D1 {
                            format!("textureDimensions({tname})")
                        } else {
                            format!("textureDimensions({tname}).x")
                        }
                    }
                    Query::Height => format!("textureDimensions({tname}).y"),
                    Query::Depth => format!("textureDimensions({tname}).z"),
                    Query::ArraySize => format!("textureNumLayers({tname})"),
                    Query::NumMipLevels => format!("textureNumLevels({tname})"),
                    Query::NumSamples => format!("textureNumSamples({tname})"),
                    _ => return Err("unsupported tex query"),
                };
                writeln!(out, "{dst}={expr};").unwrap();
            }
            (TexOp::Query(Query::Width), ArgBinding::WriteTex { slot }) => {
                writeln!(out, "{dst}=textureDimensions(stex{slot}).x;").unwrap();
            }
            (TexOp::Query(Query::Height), ArgBinding::WriteTex { slot }) => {
                writeln!(out, "{dst}=textureDimensions(stex{slot}).y;").unwrap();
            }
            _ => {
                let _ = inst;
                return Err("unsupported compute texture op");
            }
        }
        Ok(())
    }
}

fn half_to_f32(bits: u16) -> f32 {
    let sign = ((bits as u32) & 0x8000) << 16;
    let exp = ((bits >> 10) & 0x1f) as u32;
    let frac = (bits & 0x03ff) as u32;
    let fbits = if exp == 0 {
        if frac == 0 {
            sign
        } else {
            let shift = frac.leading_zeros() - 21;
            let e = 127 - 14 - shift;
            let m = (frac << (shift + 1)) & 0x3ff;
            sign | (e << 23) | (m << 13)
        }
    } else if exp == 31 {
        sign | 0x7f80_0000 | (frac << 13)
    } else {
        sign | ((exp + 112) << 23) | (frac << 13)
    };
    f32::from_bits(fbits)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn half_conversion_handles_normal_subnormal_and_zero() {
        assert_eq!(half_to_f32(0x0000), 0.0);
        assert_eq!(half_to_f32(0x3c00), 1.0);
        assert_eq!(half_to_f32(0xbc00), -1.0);
        assert_eq!(half_to_f32(0x4000), 2.0);
        assert!((half_to_f32(0x0001) - 2.0f32.powi(-24)).abs() < 1e-12);
    }

    #[test]
    fn rejects_invalid_inputs() {
        assert_eq!(compile_generic(b"MTLB", "", &[]), Err("compute entry name"));
        assert_eq!(compile_generic(b"MTLB", "k", &[]), Err("container"));
        assert_eq!(compile_generic(b"not-a-lib", "k", &[]), Err("container"));
    }

    #[test]
    fn lowers_buffer_threadgroup_barrier_loop_and_textures_to_wgsl() {
        let mut mb = air::ir::build::ModuleBuilder::new();
        let ty_void = mb.ty(Type::Void);
        let ty_i1 = mb.ty(Type::Int(1));
        let ty_i32 = mb.ty(Type::Int(32));
        let ty_f32 = mb.ty(Type::Float);
        let ty_v3i32 = mb.ty(Type::Vector {
            elem: ty_i32,
            len: 3,
        });
        let ty_ptr_dev = mb.ty(Type::Ptr {
            space: AddrSpace::Device,
        });
        let ty_ptr_tg = mb.ty(Type::Ptr {
            space: AddrSpace::Threadgroup,
        });
        let ty_fn = mb.ty(Type::Function {
            ret: ty_void,
            params: Box::new([ty_ptr_dev, ty_ptr_dev, ty_ptr_tg, ty_v3i32]),
            vararg: false,
        });
        let ty_sync_fn = mb.ty(Type::Function {
            ret: ty_void,
            params: Box::new([]),
            vararg: false,
        });
        let sync_decl = mb.declare("air.wg.barrier", ty_sync_fn);
        let c_zero = mb.constant(ty_i32, Const::Int(0));
        let c_one = mb.constant(ty_i32, Const::Int(1));
        let c_four = mb.constant(ty_i32, Const::Int(4));
        let c_fzero = mb.constant(ty_f32, Const::Float(0));

        let mut fb = mb.define("sum_kernel", ty_fn);
        let b0 = BlockId::new(0);
        let b1 = fb.block();
        let b2 = fb.block();

        let id_gx = fb.push(
            ty_i32,
            InstKind::ExtractElement {
                vec: Value::Arg(ArgIdx::new(3)),
                idx: Value::Const(c_zero),
            },
        );
        let id_tg_ptr = fb.push(
            ty_ptr_tg,
            InstKind::Gep {
                src_ty: ty_f32,
                base: Value::Arg(ArgIdx::new(2)),
                indices: Box::new([id_gx]),
                inbounds: true,
            },
        );
        fb.push_void(InstKind::Store {
            val: Value::Const(c_fzero),
            ptr: id_tg_ptr,
            align: None,
            volatile: false,
            atomic: None,
        });
        fb.push_void(InstKind::Call(Box::new(Call {
            callee: Callee::Air {
                decl: sync_decl,
                op: A::Sync(air::intrinsics::Sync::Barrier {
                    name: air::intrinsics::BarrierName::Threadgroup,
                    flags: air::intrinsics::MemFlags {
                        threadgroup: true,
                        ..Default::default()
                    },
                    order: None,
                    scope: air::intrinsics::ThreadScope::Threadgroup,
                    memory: air::intrinsics::ThreadScope::Threadgroup,
                }),
            },
            args: Box::new([]),
            fmf: FastMath::NONE,
            attrs: None,
            range: None,
            tail: TailKind::None,
        })));
        fb.br(b1);

        fb.switch_to(b1);
        let next_acc_ref = Value::Inst(InstId::new(9));
        let next_i_ref = Value::Inst(InstId::new(10));
        let id_phi_i = fb.push(
            ty_i32,
            InstKind::Phi {
                incoming: Box::new([(Value::Const(c_zero), b0), (next_i_ref, b1)]),
                fmf: FastMath::NONE,
            },
        );
        let id_phi_acc = fb.push(
            ty_f32,
            InstKind::Phi {
                incoming: Box::new([(Value::Const(c_fzero), b0), (next_acc_ref, b1)]),
                fmf: FastMath::NONE,
            },
        );
        let id_b0_ptr = fb.push(
            ty_ptr_dev,
            InstKind::Gep {
                src_ty: ty_f32,
                base: Value::Arg(ArgIdx::new(0)),
                indices: Box::new([id_phi_i]),
                inbounds: true,
            },
        );
        let id_val = fb.push(
            ty_f32,
            InstKind::Load {
                ptr: id_b0_ptr,
                align: None,
                volatile: false,
                atomic: None,
                range: None,
                speculative: false,
            },
        );
        let id_next_acc = fb.bin(BinOp::FAdd, id_phi_acc, id_val);
        let id_next_i = fb.bin(BinOp::Add, id_phi_i, Value::Const(c_one));
        assert_eq!(id_next_acc, next_acc_ref);
        assert_eq!(id_next_i, next_i_ref);
        let id_cmp = fb.push(
            ty_i1,
            InstKind::ICmp {
                pred: IntPredicate::Ult,
                a: id_next_i,
                b: Value::Const(c_four),
            },
        );
        fb.cond_br(id_cmp, b1, b2);

        fb.switch_to(b2);
        let id_b1_ptr = fb.push(
            ty_ptr_dev,
            InstKind::Gep {
                src_ty: ty_f32,
                base: Value::Arg(ArgIdx::new(1)),
                indices: Box::new([id_gx]),
                inbounds: true,
            },
        );
        fb.push_void(InstKind::Store {
            val: id_next_acc,
            ptr: id_b1_ptr,
            align: None,
            volatile: false,
            atomic: None,
        });
        fb.ret(None);
        let k_func = fb.finish();
        let module = mb.finish().expect("valid test AIR module");

        let slot = |index: u32| air::abi::Slot {
            index: AbiInt::Const(index),
            count: AbiInt::Const(1),
        };
        let ep = air::abi::EntryPoint {
            func: k_func,
            name: air::error::DiagName::new("sum_kernel"),
            stage: Stage::Kernel {
                max_total_threads: None,
                work_group_size: None,
            },
            params: vec![
                air::abi::ParamBinding {
                    param: 0,
                    role: ParamRole::Buffer(air::abi::BufferArg {
                        location: slot(0),
                        access: Access::Read,
                        space: AddrSpace::Device,
                        buffer_size: None,
                        layout: None,
                        raster_order_group: None,
                    }),
                    ty: air::abi::ArgTypeInfo::default(),
                    name: None,
                    unused: false,
                    predicate: None,
                },
                air::abi::ParamBinding {
                    param: 1,
                    role: ParamRole::Buffer(air::abi::BufferArg {
                        location: slot(1),
                        access: Access::ReadWrite,
                        space: AddrSpace::Device,
                        buffer_size: None,
                        layout: None,
                        raster_order_group: None,
                    }),
                    ty: air::abi::ArgTypeInfo::default(),
                    name: None,
                    unused: false,
                    predicate: None,
                },
                air::abi::ParamBinding {
                    param: 2,
                    role: ParamRole::Threadgroup(air::abi::BufferArg {
                        location: slot(0),
                        access: Access::ReadWrite,
                        space: AddrSpace::Threadgroup,
                        buffer_size: None,
                        layout: None,
                        raster_order_group: None,
                    }),
                    ty: air::abi::ArgTypeInfo::default(),
                    name: None,
                    unused: false,
                    predicate: None,
                },
                air::abi::ParamBinding {
                    param: 3,
                    role: ParamRole::Builtin(Builtin::ThreadPositionInGrid),
                    ty: air::abi::ArgTypeInfo::default(),
                    name: None,
                    unused: false,
                    predicate: None,
                },
            ],
            outputs: vec![],
            user_annotation: None,
            mismatched_component_counts: false,
        };
        let mut meter = Meter::new(&Budget::with_deadline(None));
        let wgsl = lower_parts(&module, k_func, &ep, module.data_layout(), &mut meter)
            .expect("generic compute lower");
        assert!(wgsl.starts_with(
            "//META {\"buffers\":[[0,0],[1,1]],\"readTex\":[],\"writeTex\":[],\"samplers\":[],\"hasTg\":true}\n"
        ));
        assert!(wgsl.contains("var<storage,read> buf0:array<u32>;"));
        assert!(wgsl.contains("var<storage,read_write> buf1:array<u32>;"));
        assert!(wgsl.contains("var<workgroup> tg0:array<u32,4096>;"));
        assert!(wgsl.contains("workgroupBarrier();"));
        assert!(wgsl.contains("loop {"));
        assert!(wgsl.contains("bitcast<f32>(buf0["));
        assert!(wgsl.contains("buf1["));
        assert!(!wgsl.contains("sum_kernel"));
    }

    #[test]
    fn lowers_sub32_half_struct_and_atomics_via_real_metallib() {
        use std::process::Command;
        let check = Command::new("xcrun")
            .args(["-sdk", "macosx", "-find", "metal"])
            .output();
        if !matches!(check, Ok(ref o) if o.status.success()) {
            return;
        }
        let dir = std::env::temp_dir().join(format!("tabphone-v10-gc-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let msl = r#"
#include <metal_stdlib>
using namespace metal;

struct Particle {
    float2 pos;
    half size;
    half3 color;
    ushort2 flags;
    uchar4 rgba;
    bool alive;
};

kernel void particle_kernel(
    device Particle* particles [[buffer(0)]],
    device atomic_uint* hist [[buffer(1)]],
    constant float& dt [[buffer(2)]],
    uint gid [[thread_position_in_grid]])
{
    Particle p = particles[gid];
    p.pos += float2(dt, -dt);
    p.size = half(float(p.size) * 0.99f);
    p.color = half3(saturate(float3(p.color) + float3(0.01f)));
    p.flags = ushort2(p.flags.x + 1, p.flags.y);
    p.rgba = uchar4(p.rgba.x, p.rgba.y, p.rgba.z, uchar(clamp(int(p.rgba.w) - 1, 0, 255)));
    p.alive = p.rgba.w > 0;
    particles[gid] = p;
    atomic_fetch_add_explicit(&hist[p.rgba.w & 15u], 1u, memory_order_relaxed);
}
"#;
        let src = dir.join("p.metal");
        let air = dir.join("p.air");
        let lib = dir.join("p.metallib");
        std::fs::write(&src, msl).unwrap();
        let st1 = Command::new("xcrun")
            .args(["-sdk", "macosx", "metal", "-c"])
            .arg(&src)
            .arg("-o")
            .arg(&air)
            .status()
            .unwrap();
        assert!(st1.success(), "xcrun metal -c failed");
        let st2 = Command::new("xcrun")
            .args(["-sdk", "macosx", "metallib"])
            .arg(&air)
            .arg("-o")
            .arg(&lib)
            .status()
            .unwrap();
        assert!(st2.success(), "xcrun metallib failed");
        let bytes = std::fs::read(&lib).unwrap();
        let _ = std::fs::remove_dir_all(&dir);

        let wgsl = compile_generic(&bytes, "particle_kernel", &[])
            .expect("particle_kernel with half/half3/ushort2/uchar4/bool/atomic must compile");
        assert!(wgsl.contains("var<storage,read_write> buf0:array<u32>;"));
        assert!(wgsl.contains("var<storage,read_write> buf1:array<atomic<u32>>;"));
        assert!(wgsl.contains("atomicAdd(&buf1["));
        assert!(wgsl.contains("pack2x16float("));
        assert!(wgsl.contains("unpack2x16float("));
        assert!(!wgsl.contains("particle_kernel"));
        assert!(!wgsl.contains("Particle"));
    }
}
