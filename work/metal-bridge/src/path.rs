// SPDX-License-Identifier: GPL-3.0-or-later
//! Vertex-id expansion of instanced AxisAlignedRect records. The GPU vertex
//! fetch unit supplies one pair of bounds and a half color per instance.
use super::*;
pub const NAMES: [&str; 2] = ["path_blit_vert_lph", "attachment_clear_frag_lph"];
pub(super) fn lower(e: &air::Entry, profile: usize, bytes: &[u8]) -> Result<(String, u32)> {
    if profile == 141 {
        if !matches!(e.ep.stage, air::abi::Stage::Vertex { patch: None })
            || e.ep.params.len() != 4
            || e.ep.params[3].ty.size != Some(24)
            || !tile::matches_air(bytes, 4192, 18325438464916960670)
        {
            return Err("path rectangle");
        }
        return Ok((
            String::from(
                r#"
@group(0) @binding(0) var<uniform> metalData:array<vec4u,29>;
struct Rect { @builtin(position) position:vec4f, @location(0) color:vec4f }
@vertex fn vs(@builtin(vertex_index) n:u32,@location(0) bounds:vec4f,@location(1) color:vec4f)->Rect{
  let p=select(bounds.zw,bounds.xy,(vec2u(n)&vec2u(1,2))!=vec2u(0));
  let x=bitcast<vec2f>(metalData[23].xy);
  let y=bitcast<vec2f>(metalData[24].xy);
  let bias=bitcast<vec2f>(metalData[26].xy);
  return Rect(vec4f((y*p.y+bias)+x*p.x,0,1),color);
}
"#,
            ),
            0,
        ));
    }
    if !matches!(e.ep.stage, air::abi::Stage::Fragment { .. })
        || e.ep.outputs.len() != 2
        || !tile::matches_air(bytes, 3008, 655559030799262190)
    {
        return Err("path clear");
    }
    Ok((
        String::from("@fragment fn fs(v:Rect)->@location(0) vec4f {return vec4f(0);}"),
        0,
    ))
}
