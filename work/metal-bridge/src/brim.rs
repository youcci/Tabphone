// SPDX-License-Identifier: GPL-3.0-or-later
//! QuartzCore outline generation. Integer edge coordinates must stay integers
//! through the jump passes, including the zero sentinel outside the mask.
use super::*;

pub const NAMES: [&str; 3] = ["brim_init_lph", "brim_jump_lph", "brim_outline_lph"];

pub(super) fn check(e: &air::Entry, profile: usize) -> Result<()> {
    use ParamRole as P;
    use air::abi::{AddressMode, Builtin, Coordinates, Filter, MipFilter, OutputRole, Stage};
    let n = profile - 111;
    if !matches!(e.ep.stage, Stage::Fragment { .. })
        || e.ep.params.len() != 5 + n
        || e.ep.outputs.len() != if n == 2 { 2 } else { 1 }
    {
        return Err("brim stage");
    }
    for (i, p) in e.ep.params.iter().enumerate() {
        let ok = match (i, &p.role) {
            (0, P::Builtin(Builtin::Position(_))) | (1 | 2, P::FragmentInput(_)) => true,
            (3 | 4, P::Texture(t)) if i == 3 || n != 0 => {
                t.location.index == AbiInt::Const(i as u32)
            }
            (_, P::Buffer(b)) if i == if n == 0 { 4 } else { 5 } => {
                b.location.index == AbiInt::Const(1) && p.ty.size == Some([2, 6, 32][n])
            }
            (6, P::Buffer(b)) if n == 2 => {
                b.location.index == AbiInt::Const(6) && p.ty.size == Some(2)
            }
            _ => false,
        };
        if !ok || p.param != i as u32 {
            return Err("brim argument");
        }
    }
    for (i, o) in e.ep.outputs.iter().enumerate() {
        if !matches!(o.role,OutputRole::RenderTarget{attachment:AbiInt::Const(a),index:0,..} if a==i as u32)
            || o.ty
                .name
                .as_ref()
                .is_none_or(|t| t.to_string() != if n == 2 { "half4" } else { "uint2" })
        {
            return Err("brim output");
        }
    }
    let [(_, s)] = e.static_samplers.as_slice() else {
        return Err("brim sampler count");
    };
    if s.address_s != AddressMode::ClampToZero
        || s.address_t != AddressMode::ClampToZero
        || s.coordinates != Coordinates::Normalized
        || s.min_filter != Filter::Nearest
        || s.mag_filter != Filter::Nearest
        || s.mip_filter != MipFilter::None
    {
        return Err("brim sampler");
    }
    Ok(())
}

pub(super) fn base(profile: usize, i: usize) -> Result<Address> {
    let (base, end) = match (profile, i) {
        (111, 4) => (0, 2),
        (112, 5) => (0, 6),
        (113, 5) => (0, 32),
        (113, 6) => (96, 98),
        _ => return Err("brim pointer"),
    };
    Ok(Address { base, end })
}

impl Shader<'_> {
    pub(super) fn brim_sample(&self, c: &Call, op: TexOp) -> Result<String> {
        match (op, &*c.args) {
            (
                TexOp::Sample {
                    compare: false,
                    offset: true,
                    lod: LodMode::Bias,
                },
                [
                    Value::Arg(tex),
                    Value::Const(id),
                    uv,
                    _,
                    offset,
                    mode,
                    _,
                    _,
                    _,
                ],
            ) if tex.index() == if self.profile == 111 { 3 } else { 4 } => {
                if !matches!(self.e.module.consts().get(*id).map(|c|&c.value),
                   Some(Const::GlobalAddr(g)) if *g==self.e.static_samplers[0].0)
                    || self.index(*mode)? != 0
                {
                    return Err("brim state");
                }
                Ok(format!(
                    "maskAt({},bitcast<vec2i>({}))",
                    self.val(*uv)?,
                    self.val(*offset)?
                ))
            }
            (TexOp::Read, [Value::Arg(tex), Value::Inst(_), xy, offset, level, _])
                if self.index(*offset)? == 0 && self.index(*level)? == 0 =>
            {
                let name = match tex.index() {
                    3 => "coordRead",
                    4 => "maskRead",
                    _ => return Err("brim texture"),
                };
                Ok(format!("{name}(vec2i({}))", self.val(*xy)?))
            }
            _ => Err("brim texture operation"),
        }
    }
}
