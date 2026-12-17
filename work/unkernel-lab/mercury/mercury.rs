// SPDX-License-Identifier: GPL-3.0-or-later
//! Mercury's two Celosia stages. Only the exact checked programs can use
//! these fixed offsets. The existing AIR translator still specializes
//! their instructions and emits both stage bodies from the supplied data.
use super::*;

pub const NAMES: [&str; 2] = ["celosia::vertexShader", "celosia::fragmentShader"];

pub fn check(e: &air::Entry, profile: usize, bytes: &[u8], params: &[u8]) -> Result<()> {
    use air::abi::Stage;
    let valid = match profile {
        150 => {
            params.is_empty()
                && tile::matches_air(bytes, 7568, 1165749382179097517)
                && matches!(e.ep.stage, Stage::Vertex { patch: None })
                && e.ep.params.len() == 8
                && e.ep.outputs.len() == 6
        }
        151 => {
            params.len() == 80
                && params.chunks_exact(40).all(|p| {
                    u32::from_le_bytes(p[0..4].try_into().unwrap()) <= 1
                        && u32::from_le_bytes(p[4..8].try_into().unwrap()) == 53
                        && p[8] <= 1
                })
                && tile::matches_air(bytes, 11056, 2090064452394135045)
                && matches!(e.ep.stage, Stage::Fragment { .. })
                && matches!(e.ep.params.len(), 17 | 22)
                && e.ep.outputs.len() == 1
        }
        _ => false,
    };
    if !valid {
        return Err("Mercury interface");
    }
    Ok(())
}

pub fn header(profile: usize) -> Result<String> {
    let args = match profile {
        150 => "airVertex(a7:u32)->AirVertex",
        151 => "airFragment(a0:vec4f,a1:vec3f,a2:vec3f,a3:vec2f,a4:vec2f,a5:f32)->vec4f",
        _ => return Err("Mercury stage"),
    };
    Ok(format!("fn {args} {{\nvar pc=0u;var prev=0u;\n"))
}

fn uniform(profile: usize, arg: usize) -> Result<(usize, usize, &'static [usize])> {
    match (profile, arg) {
        (150, 3) => Ok((0, 16, &[0, 4, 6, 8, 10, 12, 14])),
        (150, 4) => Ok((16, 144, &[0, 64, 80, 96, 112, 120, 124, 128, 132, 134, 136])),
        (150, 6) => Ok((160, 16, &[0])),
        (151, 6) => Ok((176, 16, &[0, 4, 6, 8, 10, 12, 14])),
        (151, 7) => Ok((192, 6, &[0, 2, 4])),
        (151, 8) => Ok((
            208,
            28,
            &[0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 23, 24, 25],
        )),
        (151, 9) => Ok((240, 88, &[0, 8, 16, 24, 32, 40, 48, 56, 64, 72, 80])),
        _ => Err("Mercury buffer"),
    }
}

pub fn base(profile: usize, arg: usize) -> Result<Address> {
    let (base, size, _) = uniform(profile, arg)?;
    Ok(Address {
        base,
        end: base + size,
    })
}

impl Shader<'_> {
    pub(super) fn mercury_gep(&mut self, id: InstId, arg: usize, idx: &[Value]) -> Result<()> {
        let addr = match (self.profile, arg, idx) {
            (150, 0 | 1 | 2 | 5, [vertex, field]) => {
                let words = if arg == 2 { 2 } else { 3 };
                let index = self.index(*field)?;
                if index >= words {
                    return Err("Mercury stream field");
                }
                let name = match arg {
                    0 => "position",
                    1 => "normal",
                    2 => "uv",
                    5 => "adapt",
                    _ => unreachable!(),
                };
                self.indexed.insert(
                    id.index(),
                    siri::Index::Mesh {
                        name,
                        words,
                        id: self.val(*vertex)?,
                    },
                );
                Address {
                    base: 4 * index,
                    end: 4 * words,
                }
            }
            (150, 4, [a, b, c, column]) if [a, b, c].iter().all(|v| self.index(**v) == Ok(0)) => {
                let i = self.index(*column)?;
                if i >= 4 {
                    return Err("Mercury matrix");
                }
                let base = 16 + i * 16;
                Address {
                    base,
                    end: base + 16,
                }
            }
            (_, _, [zero, field]) if self.index(*zero)? == 0 => {
                let (base, size, fields) = uniform(self.profile, arg)?;
                let offset = *fields.get(self.index(*field)?).ok_or("Mercury field")?;
                Address {
                    base: base + offset,
                    end: base + size,
                }
            }
            _ => return Err("Mercury index"),
        };
        self.addresses[id.index()] = Some(addr);
        Ok(())
    }

    pub(super) fn mercury_sample(&self, c: &Call, op: TexOp) -> Result<String> {
        match (op, &*c.args) {
            (TexOp::IsNull, [Value::Arg(tex)]) if tex.index() == 21 => {
                Ok("(metalData[21].x==0u)".to_string())
            }
            (
                TexOp::Sample { compare: false, .. },
                [Value::Arg(tex), Value::Const(_), uv, _, _, _, _, _, _],
            ) => {
                let slot = match tex.index() {
                    10 => 5,
                    11..=15 => tex.index() - 11,
                    16..=21 => tex.index() - 10,
                    _ => return Err("Mercury sample"),
                };
                let filter = if slot == 5 {
                    "noiseFilter"
                } else {
                    "colorFilter"
                };
                Ok(format!(
                    "quantizeToF16(textureSample(image{slot},{filter},{}))",
                    self.val(*uv)?
                ))
            }
            _ => Err("Mercury texture"),
        }
    }
}
