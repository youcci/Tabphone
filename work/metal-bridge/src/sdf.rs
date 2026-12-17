// SPDX-License-Identifier: GPL-3.0-or-later
//! Analytical signed distance glass. These shaders evaluate the distance
//! and normal from the shape uniforms instead of reading a second texture.
use super::*;
pub const NAMES: [&str; 20] = [
    "sdf_filter_vert_lph",
    "glass_background_sdf_r_lph",
    "glass_background_sdf_minimal_lph",
    "glass_background_sdf_cr_lph",
    "glass_background_sdf_c_lph",
    "glass_background_sdf_e_lph",
    "glass_background_sdf_re_lph",
    "glass_background_sdf_ce_lph",
    "glass_background_sdf_all_lph",
    "glass_foreground_sdf_lph",
    "sdf_filter_vert_lpf",
    "glass_background_sdf_r_lpf",
    "glass_background_sdf_minimal_lpf",
    "glass_background_sdf_cr_lpf",
    "glass_background_sdf_c_lpf",
    "glass_background_sdf_e_lpf",
    "glass_background_sdf_re_lpf",
    "glass_background_sdf_ce_lpf",
    "glass_background_sdf_all_lpf",
    "glass_foreground_sdf_lpf",
];
fn binding(profile: usize, i: usize) -> Result<(u32, usize, usize)> {
    let foreground = matches!(profile, 127 | 137);
    let half = profile < 128;
    match i {
        4 => Ok((
            1,
            0,
            if foreground {
                128
            } else if half {
                288
            } else {
                368
            },
        )),
        5 if !foreground => Ok((9, 464, 28)),
        5 | 6 => Ok((6, 496, if half { 2 } else { 4 })),
        _ => Err("SDF buffer"),
    }
}
pub(super) fn base(profile: usize, i: usize) -> Result<Address> {
    let (_, base, n) = binding(profile, i)?;
    Ok(Address {
        base,
        end: base + n,
    })
}
pub(super) fn check(e: &air::Entry, profile: usize) -> Result<()> {
    use ParamRole as P;
    use air::abi::{AddressMode, Builtin, Coordinates, Filter, MipFilter, OutputRole, Stage};
    if matches!(profile, 118 | 128) {
        return check_vertex(e, true);
    }
    if !matches!(e.ep.stage, Stage::Fragment { .. })
        || e.ep.params.len() != if matches!(profile, 127 | 137) { 6 } else { 7 }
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
        return Err("SDF fragment");
    }
    for (i, p) in e.ep.params.iter().enumerate() {
        let ok = match (i, &p.role) {
            (0, P::Builtin(Builtin::Position(_))) => true,
            (1 | 2, P::FragmentInput(_)) => p
                .name
                .as_ref()
                .is_some_and(|s| s.to_string() == if i == 1 { "sdf_uv" } else { "src_uv" }),
            (3, P::Texture(t)) => t.location.index == AbiInt::Const(3),
            (4..=6, P::Buffer(b)) => {
                let (slot, _, n) = binding(profile, i)?;
                b.location.index == AbiInt::Const(slot) && p.ty.size == Some(n as u32)
            }
            _ => false,
        };
        if !ok || p.param != i as u32 {
            return Err("SDF binding");
        }
    }
    let [(_, s)] = e.static_samplers.as_slice() else {
        return Err("SDF sampler count");
    };
    if s.address_s != AddressMode::ClampToEdge
        || s.address_t != AddressMode::ClampToEdge
        || s.coordinates != Coordinates::Normalized
        || s.min_filter != Filter::Linear
        || s.mag_filter != Filter::Linear
        || s.mip_filter != MipFilter::Linear
    {
        return Err("SDF sampler");
    }
    Ok(())
}
