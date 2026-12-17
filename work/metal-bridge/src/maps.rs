// SPDX-License-Identifier: GPL-3.0-or-later
//! VectorKit and its Alloy common library share an attribute-based draw ABI.
use super::*;
pub const NAMES: [&str; 6] = [
    "Clear::clear_vertex",
    "Clear::clear_fragment",
    "Grid::grid_vertex",
    "Grid::grid_fragment",
    "ImageCopy::imageCopy_vertex",
    "ImageCopy::imageCopy_fragment",
];
pub(super) fn check(e: &air::Entry, profile: usize) -> Result<()> {
    use ParamRole as P;
    use air::abi::{Builtin, OutputRole, Stage};
    let vertex = profile.is_multiple_of(2);
    if vertex {
        if !matches!(e.ep.stage, Stage::Vertex { patch: None })
            || e.ep.outputs.len() != if profile == 74 { 1 } else { 2 }
        {
            return Err("map vertex");
        }
    } else if !matches!(e.ep.stage, Stage::Fragment { .. })
        || e.ep.outputs.len() != 1
        || !matches!(
            e.ep.outputs[0].role,
            OutputRole::RenderTarget {
                attachment: AbiInt::Const(0),
                ..
            }
        )
    {
        return Err("map fragment");
    }
    let mut mask = 0;
    for p in &e.ep.params {
        let i = p.param;
        let ok = match (profile, i, &p.role) {
            (74 | 76, 0, P::VertexInput { location })
            | (78, 0 | 1, P::VertexInput { location }) => location.index == AbiInt::Const(i),
            (75 | 77 | 79, 0, P::Builtin(Builtin::Position(_)))
            | (77 | 79, 1, P::FragmentInput(_)) => true,
            (79, 2, P::Texture(t)) => t.location.index == AbiInt::Const(0),
            (79, 3, P::Sampler { location }) => location.index == AbiInt::Const(0),
            (_, _, P::Buffer(b)) => {
                let (slot, size) = match (profile, i) {
                    (74 | 75, 1) => (1, 32),
                    (76, 1 | 3) => (i, 80),
                    (76, 4) => (4, 64),
                    (76, 2) => (2, 368),
                    (77, 2) => (0, 80),
                    (77, 3) => (1, 64),
                    _ => return Err("map binding"),
                };
                b.location.index == AbiInt::Const(slot) && p.ty.size == Some(size)
            }
            _ => false,
        };
        if !ok {
            return Err("map argument");
        }
        mask |= 1u32 << i;
    }
    match (profile, mask) {
        (74 | 75 | 78, 3) | (76, 27 | 31) | (77 | 79, 15) => Ok(()),
        _ => Err("map layout"),
    }
}

pub(super) fn header(p: usize) -> Result<String> {
    let s = match p {
        74 => "airVertex(a0:vec2f)->AirVertex",
        75 => "airFragment(a0:vec4f)->vec4f",
        76 => "airVertex(a0:vec4f)->AirVertex",
        77 => "airFragment(a0:vec4f,a1:vec4f)->vec4f",
        78 => "airVertex(a0:vec2f,a1:vec2f)->AirVertex",
        79 => "airFragment(a0:vec4f,a1:vec2f)->vec4f",
        _ => return Err("map function"),
    };
    Ok(format!("fn {s} {{\nvar pc=0u;var prev=0u;\n"))
}

pub(super) fn base(profile: usize, i: usize) -> Result<Address> {
    let (base, size) = match (profile, i) {
        (74, 1) => (0, 32),
        (75, 1) => (32, 32),
        (76, 1) => (0, 80),
        (76, 3) => (80, 80),
        (76, 4) => (160, 64),
        (77, 2) => (224, 80),
        (77, 3) => (304, 64),
        (76, 2) => (368, 368),
        _ => return Err("map buffer"),
    };
    Ok(Address {
        base,
        end: base + size,
    })
}

impl Shader<'_> {
    pub(super) fn map_gep(&self, arg: usize, indices: &[Value]) -> Result<Address> {
        let mut a = base(self.profile, arg)?;
        let offset = match indices {
            [z, f] if self.index(*z)? == 0 => {
                let n = self.index(*f)?;
                match (self.profile, arg) {
                    (74 | 75, 1) => *[0, 16].get(n).ok_or("clear field")?,
                    (76, 4) | (77, 3) => *[0, 16, 20, 24, 32, 48].get(n).ok_or("style field")?,
                    (76, 1 | 3) | (77, 2) => *[0, 64].get(n).ok_or("view field")?,
                    _ => return Err("map field"),
                }
            }
            [z, f, m, c]
                if self.profile == 76
                    && matches!(arg, 1 | 3)
                    && [z, f, m].iter().all(|n| self.index(**n) == Ok(0))
                    && self.index(*c)? < 4 =>
            {
                self.index(*c)? * 16
            }
            [z, f, c]
                if self.profile == 76
                    && arg == 2
                    && self.index(*z)? == 0
                    && self.index(*f)? == 2
                    && self.index(*c)? < 16 =>
            {
                32 + self.index(*c)? * 16
            }
            _ => return Err("map addressing"),
        };
        a.base += offset;
        Ok(a)
    }
}
