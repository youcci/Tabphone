// SPDX-License-Identifier: GPL-3.0-or-later
//! Two-stage QuartzCore luminance reduction. Validate the exact AIR programs
//! before replacing Metal's dynamically allocated threadgroup memory. Both
//! write unnormalized float4 sums, including alpha.
use super::*;

pub(super) fn lower(e: &air::Entry, profile: usize, bytes: &[u8]) -> Result<(String, u32)> {
    let first = profile == 143;
    let (size, tag, params) = if first {
        (5296, 13944369896972458839, 9)
    } else {
        (4752, 7725708314656199520, 6)
    };
    if !matches!(e.ep.stage, air::abi::Stage::Kernel { .. })
        || e.ep.params.len() != params
        || !tile::matches_air(bytes, size, tag)
    {
        return Err("unsupported luma program");
    }
    let source = if first {
        r#"
@group(0) @binding(1) var source:texture_2d<f32>;
fn accumulate(id:vec3u,lid:u32)->vec4f {
    let origin=vec2u(params.x&65535u,params.x>>16u);
    let extent=vec2u(params.y&65535u,params.y>>16u);
    let start=origin+vec2u(id.x*8u,id.y);
    var s=vec4f();
    for(var i=0u;i<8u;i++){
        let p=start+vec2u(i,0u);
        if(all(p<extent)){s+=quantizeToF16(textureLoad(source,vec2i(p),0));}
    }
    return s;
}
"#
    } else {
        r#"
@group(0) @binding(1) var<storage,read> sums:array<vec4f>;
fn accumulate(id:vec3u,lid:u32)->vec4f {
    var s=vec4f();
    let step=min(params.z,arrayLength(&sums));
    let first=lid*step;
    let end=min(first+step,min(params.w,arrayLength(&sums)));
    for(var i=first;i<end;i++){s+=sums[i];}
    return s;
}
"#
    };
    Ok((
        source.to_owned()
            + r#"
@group(0) @binding(0) var<uniform> params:vec4u;
@group(0) @binding(2) var<storage,read_write> outputSums:array<vec4f>;
var<workgroup> partial:array<vec4f,lanes>;
@compute @workgroup_size(groupX,groupY,1) fn main(@builtin(global_invocation_id) id:vec3u,
    @builtin(local_invocation_index) lid:u32,@builtin(workgroup_id) group:vec3u,
    @builtin(num_workgroups) grid:vec3u){
    partial[lid]=accumulate(id,lid);
    workgroupBarrier();
    for(var step=lanes>>1u;step>0u;step=step>>1u){
        if(lid<step){partial[lid]+=partial[lid+step];}
        workgroupBarrier();
    }
    if(lid==0u){outputSums[group.y*grid.x+group.x]=partial[0];}
}
"#,
        0,
    ))
}
