// SPDX-License-Identifier: GPL-3.0-or-later
//! Recognize QuartzCore's explicit imageblock kernels. WebGPU has no Metal
//! imageblock. Lower their tile stores to separate destination-level draws.
//! Restrict the optimization to the exact AIR programs whose addressing,
//! barrier placement, edge modes and reduction order have been checked.
use super::*;
pub const NAMES: [&str; 3] = [
    "variable_blur_copy_base_mip_compute",
    "variable_blur_downsample_compute",
    "variable_blur_downsample_compute_agx2",
];
pub(super) fn lower(e: &air::Entry, profile: usize, bytes: &[u8]) -> Result<(String, u32)> {
    use air::abi::Stage;
    let n = profile - 138;
    let (size, tag) = [
        (7808, 8163430426844758467),
        (7744, 2179886834846570510),
        (8624, 8200385672622277442),
    ][n];
    if !matches_air(bytes, size, tag)
        || !matches!(e.ep.stage, Stage::Kernel { .. })
        || e.ep.params.len() != [6, 8, 7][n]
        || !matches!(e.ep.params[0].role, ParamRole::Imageblock(_))
    {
        return Err("unsupported imageblock program");
    }
    // The per-thread intermediate is a half4. Retain the rounded sums at
    // the four radii and the final low-magnitude cutoff where present.
    let mut code = String::from(
        r#"
fn reduceTile(p:vec2i)->vec4f {
  let diagonals=add4(tap(p+vec2i(1,-1)),tap(p+vec2i(-1,-1)),tap(p+vec2i(-1,1)),tap(p+vec2i(1,1)));
  let cross1=add4(tap(p+vec2i(-1,0)),tap(p+vec2i(0,-1)),tap(p+vec2i(1,0)),tap(p+vec2i(0,1)));
  let cross2=add4(tap(p+vec2i(-2,0)),tap(p+vec2i(0,-2)),tap(p+vec2i(2,0)),tap(p+vec2i(0,2)));
  let a=quantizeToF16(diagonals*unpack2x16float(11503u).x);
  let b=quantizeToF16(tap(p)*unpack2x16float(11968u).x);
  let c=quantizeToF16(cross1*unpack2x16float(11718u).x);
  let d=quantizeToF16(cross2*unpack2x16float(11062u).x);
  let value=add4(a,b,c,d);
"#,
    );
    code.push_str(if n==2 {"return value;}"}else{
        "return vec4f(select(value.rgb,vec3f(0),abs(value.rgb)<vec3f(unpack2x16float(1678u).x)),value.a);}"
    });
    Ok((code, 0))
}
pub(super) fn matches_air(bytes: &[u8], size: usize, tag: u64) -> bool {
    let hash = bytes.iter().fold(0xcbf29ce484222325u64, |h, x| {
        (h ^ (*x as u64)).wrapping_mul(0x100000001b3)
    });
    bytes.len() == size && hash == tag
}
