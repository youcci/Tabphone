// SPDX-License-Identifier: GPL-3.0-or-later
//! SiriUICore uses vertex pulling instead of MTLVertexDescriptor. The shader
//! bodies still come from the caller's metallib, including function constants.
use super::*;

pub const NAMES: [&str; 10] = [
    "quadGen",
    "blitNearest",
    "shadowGenVert",
    "shadowFrag",
    "sphereVert",
    "sphereFrag",
    "compSphereVert",
    "compositeSphere",
    "siriChipVert",
    "siriChipFrag",
];

// Each item describes the Metal slots and sizes for one entry. Negative
// entries denote a varying, builtin, texture or framebuffer input.
pub fn check(e: &air::Entry, profile: usize) -> Result<()> {
    use ParamRole as P;
    use air::abi::{Builtin, OutputRole, Stage};
    let v = profile.is_multiple_of(2);
    let params: &[i32] = match profile {
        64 => &[4, -1],
        65 => &[-3, -4, 3004, -10],
        66 => &[-1, 4, 1004],
        67 => &[-3, -4, -4, 4, -10, -11],
        68 => &[16, 2096, -10, -1],
        69 => &[-3],
        70 => &[16, 1004, 2096, -10, -1],
        71 => &[-3, -4, -4, -4, -4, -4, -4, -5, 4, 1004, 2004, 3004, -10],
        72 => &[48, 1480, -10, -1, -2],
        73 => &[-3, -4, -4, -4, -4, -4, 24, 1004, -10],
        _ => return Err("Siri stage"),
    };
    if e.ep.params.len() != params.len()
        || if v {
            !matches!(e.ep.stage, Stage::Vertex { patch: None })
                || e.ep.outputs.len() != [2, 3, 1, 7, 6][(profile - 64) / 2]
        } else {
            !matches!(e.ep.stage, Stage::Fragment { .. })
                || e.ep.outputs.len() != 1
                || !matches!(
                    e.ep.outputs[0].role,
                    OutputRole::RenderTarget {
                        attachment: AbiInt::Const(0),
                        ..
                    }
                )
        }
    {
        return Err("Siri interface");
    }
    for (i, p) in e.ep.params.iter().enumerate() {
        let valid = match (params[i], &p.role) {
            (-1, P::Builtin(Builtin::VertexId))
            | (-2, P::Builtin(Builtin::InstanceId))
            | (-3, P::Builtin(Builtin::Position(_)))
            | (-4, P::FragmentInput(_))
            | (
                -5,
                P::ColorInput {
                    index: AbiInt::Const(0),
                    ..
                },
            ) => true,
            (n, P::Texture(t)) if n <= -10 => t.location.index == AbiInt::Const((-10 - n) as u32),
            (n, P::Buffer(b)) if n > 0 => {
                b.location.index == AbiInt::Const(n as u32 / 1000)
                    && p.ty.size == Some(n as u32 % 1000)
            }
            _ => false,
        };
        if !valid || p.param != i as u32 {
            return Err("Siri argument");
        }
    }
    Ok(())
}

pub fn header(profile: usize) -> Result<String> {
    let s = match profile {
        64 => "airVertex(a1:u32)->AirVertex",
        65 => "airFragment(a0:vec4f,a1:vec2f)->vec4f",
        66 => "airVertex(a0:u32)->AirVertex",
        67 => "airFragment(a0:vec4f,a1:vec2f,a2:vec2f)->vec4f",
        68 => "airVertex(a3:u32)->AirVertex",
        69 => "airFragment(a0:vec4f)->f32",
        70 => "airVertex(a4:u32)->AirVertex",
        71 => "airFragment(a0:vec4f,a1:vec2f,a2:vec3f,a3:f32,a4:f32,a5:f32,a6:f32,a7:vec4f)->vec4f",
        72 => "airVertex(a3:u32,a4:u32)->AirVertex",
        73 => "airFragment(a0:vec4f,a1:f32,a2:f32,a3:f32,a4:f32,a5:u32)->vec4f",
        _ => return Err("Siri function"),
    };
    Ok(format!("fn {s} {{\nvar pc=0u;var prev=0u;\n"))
}

pub fn base(profile: usize, arg: usize) -> Result<Address> {
    let (base, size) = match (profile, arg) {
        (64, 0) | (66, 1) => (0, 4),
        (66, 2) | (70, 1) => (4, 4),
        (68, 1) | (70, 2) => (16, 96),
        (72, 1) => (0, 480),
        (65, 2) | (67, 3) => (480, 4),
        (71, i @ 8..=11) => (480 + (i - 8) * 4, 4),
        (73, 6) => (480, 24),
        (73, 7) => (504, 4),
        _ => return Err("Siri buffer"),
    };
    Ok(Address {
        base,
        end: base + size,
    })
}

pub(super) enum Index {
    Vertex { id: String, words: usize },
    Matrix(String),
    Color(String),
}

impl Index {
    pub(super) fn word(&self, p: usize) -> String {
        match self {
            Self::Vertex { id, words } => format!("geometry[({id} & 65535u)*{words}u+{}u]", p / 4),
            Self::Matrix(i) => format!("metalData[min({i},5u)*4u+{}u][{}]", p / 16, p % 16 / 4),
            Self::Color(i) => {
                let index = format!("(min({i},2u)*2u+{}u)", p / 4);
                format!("metalData[{index}/4u][{index}%4u]")
            }
        }
    }
}

impl Shader<'_> {
    // Limit dynamic indexing to a declared matrix array, constant color
    // table or a vertex stream. No GPU addresses are passed through to WGSL.
    pub(super) fn siri_gep(&mut self, id: InstId, arg: usize, indices: &[Value]) -> Result<()> {
        let p = self.profile;
        let (addr, extra) = match (p, arg, indices) {
            (68 | 70 | 72, 0, [vid, field]) => {
                let stride = if p == 72 { 48 } else { 16 };
                let base = *[0, 16, 32, 40]
                    .get(self.index(*field)?)
                    .ok_or("geometry field")?;
                if base >= stride {
                    return Err("vertex stride");
                }
                (
                    Address { base, end: stride },
                    Some(Index::Vertex {
                        id: self.val(*vid)?,
                        words: stride / 4,
                    }),
                )
            }
            (72, 1, [z, m, i, f, c])
                if self.index(*z)? == 0
                    && self.index(*m)? == 1
                    && self.index(*f)? == 0
                    && self.index(*c)? < 4 =>
            {
                let base = 64 + self.index(*c)? * 16;
                (
                    Address {
                        base,
                        end: base + 16,
                    },
                    Some(Index::Matrix(self.val(*i)?)),
                )
            }
            (73, 6, [z, f, i]) if self.index(*z)? == 0 && self.index(*f)? == 0 => {
                let base = 480;
                (
                    Address {
                        base,
                        end: base + 8,
                    },
                    Some(Index::Color(self.val(*i)?)),
                )
            }
            (68 | 70 | 72, _, [z, f, m, c])
                if [z, f, m].iter().all(|n| self.index(**n) == Ok(0)) && self.index(*c)? < 4 =>
            {
                let base = siri::base(p, arg)?.base + self.index(*c)? * 16;
                (
                    Address {
                        base,
                        end: base + 16,
                    },
                    None,
                )
            }
            (68 | 70 | 72, _, [z, f]) if self.index(*z)? == 0 => {
                let base = siri::base(p, arg)?.base
                    + match (p, self.index(*f)?) {
                        (72, 2) => 448,
                        (72, 3) => 464,
                        (68 | 70, 1) => 64,
                        (68 | 70, 2) => 80,
                        _ => return Err("Siri field"),
                    };
                (
                    Address {
                        base,
                        end: base + 16,
                    },
                    None,
                )
            }
            _ => return Err("Siri indexing"),
        };
        self.addresses[id.index()] = Some(addr);
        if let Some(expr) = extra {
            self.indexed.insert(id.index(), expr);
        }
        Ok(())
    }

    pub(super) fn siri_sample(&self, c: &Call) -> Result<String> {
        let [
            Value::Arg(tex),
            Value::Const(_),
            coord,
            _,
            offset,
            mode,
            _,
            _,
            _,
        ] = &*c.args
        else {
            return Err("Siri sample");
        };
        if self.index(*offset)? != 0 || self.index(*mode)? != 0 {
            return Err("Siri sample mode");
        }
        let (image, sampler) = match (self.profile, tex.index()) {
            (65, 3) => ("image0", "nearest"),
            (67, 4) | (71, 12) | (73, 8) => ("image0", "linearFilter"),
            (67, 5) => ("image1", "linearFilter"),
            (68 | 72, 2) | (70, 3) => ("noise", "noiseFilter"),
            _ => return Err("Siri texture"),
        };
        let mut uv = self.val(*coord)?;
        if self.profile == 73 {
            uv = format!("vec2f({uv},0.5)");
        }
        Ok(format!(
            "quantizeToF16(textureSampleLevel({image},{sampler},{uv},0.0))"
        ))
    }
}
