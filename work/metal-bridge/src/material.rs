// SPDX-License-Identifier: GPL-3.0-or-later
//! Compositor surfaces with a color lookup or a spatially varying blur.
//! The slots below are selected from the specialized fragment signature.
use super::*;
use air::abi::{AddressMode, Builtin, Coordinates, Filter, MipFilter, OutputRole, Stage};
pub const NAMES: [&str; 5] = [
    "home_affordance_base_lph",
    "variable_blur_downsample_frag_lph",
    "variable_blur_clamp_downsample_frag_lph",
    "variable_blur_frag_lph",
    "displacement_map_lph",
];

fn buffer(profile: usize, i: usize) -> Result<(u32, usize, usize)> {
    match (profile, i) {
        (148, 5) => Ok((1, 0, 32)),
        (148, 6) => Ok((6, 96, 2)),
        (114, 5) => Ok((1, 0, 16)),
        (115 | 116, 4) => Ok((1, 0, 32)),
        (115 | 116, 5) | (117, 8) => Ok((6, 96, 2)),
        (117, 5) => Ok((5, 80, 2)),
        (117, 7) => Ok((1, 0, 64)),
        _ => Err("material buffer"),
    }
}
pub(super) fn base(profile: usize, i: usize) -> Result<Address> {
    let (_, base, n) = buffer(profile, i)?;
    Ok(Address {
        base,
        end: base + n,
    })
}
pub(super) fn check(e: &air::Entry, profile: usize) -> Result<()> {
    use ParamRole as P;
    let down = matches!(profile, 115 | 116);
    if !matches!(e.ep.stage, Stage::Fragment { .. })
        || e.ep.params.len()
            != match profile {
                117 => 9,
                148 => 7,
                _ => 6,
            }
        || e.ep.outputs.len() != 1
        || !matches!(
            e.ep.outputs[0].role,
            OutputRole::RenderTarget {
                attachment: AbiInt::Const(0),
                index: 0,
                ..
            }
        )
        || e.ep.outputs[0]
            .ty
            .name
            .as_ref()
            .is_none_or(|s| s.to_string() != "half4")
    {
        return Err("material output");
    }
    for (i, p) in e.ep.params.iter().enumerate() {
        let ok = match (i, &p.role) {
            (0, P::Builtin(Builtin::Position(_))) | (1, P::FragmentInput(_)) => true,
            (2, P::FragmentInput(_)) if !down => true,
            (2, P::Texture(t)) if down => t.location.index == AbiInt::Const(3),
            (3, P::Sampler { location }) if down => location.index == AbiInt::Const(0),
            (3 | 4, P::Texture(t)) if !down => t.location.index == AbiInt::Const(i as u32),
            (6, P::Texture(t)) if profile == 117 => t.location.index == AbiInt::Const(9),
            (_, P::Buffer(b)) => {
                let (slot, _, n) = buffer(profile, i)?;
                b.location.index == AbiInt::Const(slot) && p.ty.size == Some(n as u32)
            }
            _ => false,
        };
        if !ok || p.param != i as u32 {
            return Err("material argument");
        }
    }
    Ok(())
}

impl Shader<'_> {
    pub(super) fn material_sample(&self, c: &Call, op: TexOp) -> Result<String> {
        use AddressMode::{ClampToEdge, ClampToZero, Repeat};
        use Filter::{Linear, Nearest};
        use MipFilter as Mip;
        if let TexOp::Query(q) = op {
            if self.profile != 117 || !matches!(c.args.first(),Some(Value::Arg(a)) if a.index()==3)
            {
                return Err("material query");
            }
            return match (q, &*c.args) {
                (Query::NumMipLevels, [_]) => Ok("textureNumLevels(sourceTexture)".into()),
                (Query::Width | Query::Height, [_, level]) => Ok(format!(
                    "textureDimensions(sourceTexture,{}).{}",
                    self.val(*level)?,
                    if q == Query::Width { "x" } else { "y" }
                )),
                _ => Err("material dimension"),
            };
        }
        let [
            Value::Arg(tex),
            Value::Const(id),
            uv,
            _,
            offset,
            mode,
            lod,
            _,
            _,
        ] = &*c.args
        else {
            return Err("material sample");
        };
        let Some(Const::GlobalAddr(global)) = self.e.module.consts().get(*id).map(|c| &c.value)
        else {
            return Err("material sampler");
        };
        let (_, s) = self
            .e
            .static_samplers
            .iter()
            .find(|(g, _)| g == global)
            .ok_or("material sampler global")?;
        if self.index(*offset)? != 0
            || s.coordinates != Coordinates::Normalized
            || s.min_filter != s.mag_filter
            || s.address_s != s.address_t
            || s.max_anisotropy != 1
            || s.lod_bias.0 != 0
            || s.lod_min_clamp.0 != 0
            || s.compare != air::abi::CompareFunction::Never
            || s.reduction != air::abi::Reduction::WeightedAverage
        {
            return Err("material sampler state");
        }
        let level = match op {
            TexOp::Sample {
                compare: false,
                offset: true,
                lod: LodMode::Level,
            } if self.index(*mode)? == 1 => true,
            TexOp::Sample {
                compare: false,
                offset: true,
                lod: LodMode::Bias,
            } if self.index(*mode)? == 0 => false,
            _ => return Err("material sample mode"),
        };
        let uv = self.val(*uv)?;
        let lod = self.val(*lod)?;
        let sample = match (
            self.profile,
            tex.index(),
            s.address_s,
            s.min_filter,
            s.mip_filter,
            level,
        ) {
            (114, 3 | 4, ClampToEdge, Linear, Mip::None, false)
            | (148, 3 | 4, ClampToEdge, Linear, Mip::Nearest, false) => {
                let t = if tex.index() == 3 {
                    "sourceTexture"
                } else {
                    "auxTexture"
                };
                format!("textureSampleLevel({t},edgeSampler,{uv},0.0)")
            }
            (115, 2, ClampToZero, Linear, Mip::Nearest, true) => format!("zeroSample({uv},{lod})"),
            (116, 2, ClampToZero, Linear, Mip::Nearest, false) => {
                format!("zeroSample({uv},textureLevel({uv})+{lod})")
            }
            (117, 3, ClampToEdge, Linear, Mip::Linear, true) => {
                format!("textureSampleLevel(sourceTexture,mipSampler,{uv},{lod})")
            }
            (117, 3, ClampToEdge, Linear, Mip::Nearest, true) => {
                format!("textureSampleLevel(sourceTexture,edgeSampler,{uv},{lod})")
            }
            (117, 4, ClampToEdge, Linear, Mip::Nearest, false) if matches!(c.args[2],Value::Arg(a) if a.index()==2) =>
            {
                format!(
                    "textureSampleGrad(auxTexture,edgeSampler,{uv},maskDx*exp2({lod}),maskDy*exp2({lod}))"
                )
            }
            (117, 6, Repeat, Nearest, Mip::None, false) => {
                format!("textureSampleLevel(noiseTexture,noiseSampler,{uv},0.0)")
            }
            _ => return Err("material source"),
        };
        Ok(format!("quantizeToF16({sample})"))
    }
}
