// SPDX-License-Identifier: GPL-3.0-or-later
//! QuartzCore downsample, upsample narrow blur and alpha mask programs. We translate the AIR
//! arithmetic, including half rounding, instead of assuming a kernel.
use super::*;
// The single-pass program has its own AIR body, but shares the offset,
// weight, optional alpha division and EDR bindings with narrow blur.
pub const SINGLE: usize = 149;
pub const NAMES: [&str; 16] = [
    "downsample_blur_vert_lph",
    "downsample_4_frag_lph",
    "downsample_6_frag_lph",
    "downsample_8_frag_lph",
    "downsample_blur_2_frag_lph",
    "downsample_blur_4_frag_lph",
    "narrow_blur_7_frag_lph",
    "narrow_blur_11_frag_lph",
    "narrow_blur_15_frag_lph",
    "narrow_blur_19_frag_lph",
    "narrow_blur_23_frag_lph",
    "narrow_blur_27_frag_lph",
    "upsample_vert_lph",
    "upsample_frag_lph",
    "alpha_threshold_lph",
    "alpha_smooth_threshold_lph",
];
pub(super) fn check(e: &air::Entry, profile: usize) -> Result<()> {
    use ParamRole as P;
    use air::abi::{Builtin, Interpolation, OutputRole, Sampling, Stage};
    let up = matches!(profile, 92 | 93);
    let threshold = matches!(profile, 94 | 95);
    let vertex = profile == 80 || profile == 92;
    let out = &e.ep.outputs;
    if vertex {
        if !matches!(e.ep.stage, Stage::Vertex { patch: None })
            || out.len() != if up { 4 } else { 2 }
            || !matches!(out[0].role, OutputRole::Position { .. })
            || !out[1..]
                .iter()
                .all(|o| matches!(o.role, OutputRole::VertexOutput(_)))
        {
            return Err("blur vertex");
        }
    } else if !matches!(e.ep.stage, Stage::Fragment { .. })
        || out.len() != 1
        || !matches!(
            out[0].role,
            OutputRole::RenderTarget {
                attachment: AbiInt::Const(0),
                index: 0,
                ..
            }
        )
    {
        return Err("blur target");
    }
    let mut mask = 0;
    for p in &e.ep.params {
        let ok = match (vertex, p.param, &p.role) {
            (true, 0..=2, P::VertexInput { location }) => {
                location.index == AbiInt::Const([0, 1, 3][p.param as usize])
            }
            (false, 0, P::Builtin(Builtin::Position(_))) => true,
            (false, i, P::FragmentInput(v)) if i == 1 || up && (2..=3).contains(&i) => matches!(
                v.interpolation,
                Interpolation::Smooth {
                    sampling: Sampling::Center,
                    perspective: true
                }
            ),
            (false, i, P::Texture(t)) if i == if up { 4 } else { 2 } => {
                t.location.index == AbiInt::Const(3)
            }
            (false, i, P::Sampler { location }) if !threshold && i == if up { 5 } else { 3 } => {
                location.index == AbiInt::Const(0)
            }
            (_, i, P::Buffer(b)) => {
                let (slot, size) = match (vertex, i) {
                    (true, 3) => (2, 64),
                    (true, 4) => (3, 16),
                    (true, 5) if up => (5, 8),
                    (false, 6) if up => (6, 2),
                    (false, 3) if threshold => (1, if profile == 94 { 24 } else { 16 }),
                    (false, 4) if threshold => (6, 2),
                    (false, 4) if !up => (1, if profile < 86 { 80 } else { 88 }),
                    (false, 5) if !up && !threshold => (6, 2),
                    _ => return Err("blur buffer"),
                };
                b.location.index == AbiInt::Const(slot) && p.ty.size == Some(size)
            }
            _ => false,
        };
        if !ok {
            return Err("blur binding");
        }
        mask |= 1u32 << p.param;
    }
    if mask
        != match (up, vertex) {
            (false, true) => 31,
            (false, false) if threshold => 31,
            (true, false) => 127,
            _ => 63,
        }
    {
        return Err("blur parameters");
    }
    Ok(())
}

impl Shader<'_> {
    // Both threshold passes use a constexpr normalized, non-mipmapped
    // linear edge sampler. Never substitute a guest bound sampler for it.
    pub(super) fn alpha_sampler(&self, id: ConstId) -> Result<()> {
        use air::abi::{AddressMode, CompareFunction, Coordinates, Filter, MipFilter, Reduction};
        let Some(Const::GlobalAddr(global)) = self.e.module.consts().get(id).map(|c| &c.value)
        else {
            return Err("alpha sampler global");
        };
        let [(g, state)] = self.e.static_samplers.as_slice() else {
            return Err("alpha sampler count");
        };
        if global != g
            || state.address_s != AddressMode::ClampToEdge
            || state.address_t != AddressMode::ClampToEdge
            || state.min_filter != Filter::Linear
            || state.mag_filter != Filter::Linear
            || state.mip_filter != MipFilter::None
            || state.coordinates != Coordinates::Normalized
            || state.compare != CompareFunction::Never
            || state.max_anisotropy != 1
            || state.lod_min_clamp.0 != 0
            || state.lod_bias.0 != 0
            || state.reduction != Reduction::WeightedAverage
        {
            return Err("alpha sampler state");
        }
        Ok(())
    }

    pub(super) fn blur_gep(&self, base: Value, indices: &[Value]) -> Result<Address> {
        let (base, end) = match (base, indices) {
            (Value::Arg(a), [z, field, i]) if a.index() == 4 && self.index(*z)? == 0 => {
                let idx = self.index(*i)?;
                match self.index(*field)? {
                    0 if idx < 8 => (idx * 8, 64),
                    1 if idx < 2 => (64 + idx * 8, 80),
                    _ => return Err("blur argument"),
                }
            }
            (Value::Arg(a), [z, field])
                if self.profile >= 86
                    && a.index() == 4
                    && self.index(*z)? == 0
                    && self.index(*field)? == 2 =>
            {
                (80, 82)
            }
            (Value::Inst(_), [i]) => {
                let a = self.addr(base)?;
                let idx = self.index(*i)?;
                if idx >= 8 || a.base + idx * 8 >= a.end || !matches!(a.end, 64 | 80) {
                    return Err("blur index");
                }
                (a.base + idx * 8, a.end)
            }
            _ => return Err("blur addressing"),
        };
        Ok(Address { base, end })
    }
}
