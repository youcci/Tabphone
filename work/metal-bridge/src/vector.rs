// SPDX-License-Identifier: GPL-3.0-or-later
//! VectorKit tile, road and label programs. Keep the specialized AIR field
//! indices, including holes left by conditional function arguments.
use super::*;
use ParamRole as P;
use air::abi::{Builtin, OutputRole, Stage};
// The first eight words give the live byte lengths of this stage's Metal
// buffer slots. The last word identifies textures, samplers and color input.
pub(super) type Slots = [u32; 9];
pub(super) fn record_load(slots: &mut Slots, at: usize, bytes: usize) -> Result<()> {
    if at >= 8192 || bytes > 512 - at % 512 {
        return Err("map slot bounds");
    }
    let n = at / 512 % 8;
    slots[n] = slots[n].max((at % 512 + bytes) as u32);
    Ok(())
}
pub(super) const FIRST: usize = 160;
pub(super) const PATTERN_FRAGMENT: usize = FIRST + 13;
pub(super) const HILLSHADE: usize = FIRST + 23;
const GLOW_ALPHA: usize = FIRST + 25;
pub(super) const NAMES: &[&str] = &[
    "PolygonFill::polygonFill_vertex",
    "PolygonFill::polygonFill_fragment",
    "PolygonAnimatableFill::polygonAnimatableFill_vertex",
    "PolygonAnimatableFill::polygonAnimatableFill_fragment",
    "PolygonSolidFill::polygonSolidFill_vertex",
    "PolygonSolidFill::polygonSolidFill_fragment",
    "PolygonStroke::polygonStroke_vertex",
    "PolygonStroke::polygonStroke_fragment",
    "PolygonAnimatableStroke::polygonAnimatableStroke_vertex",
    "PolygonAnimatableStroke::polygonAnimatableStroke_fragment",
    "SolidRibbon::solidRibbon_vertex",
    "SolidRibbon::solidRibbon_fragment",
    "PatternedRibbon::patternedRibbon_vertex",
    "PatternedRibbon::patternedRibbon_fragment",
    "GlyphWithNormalHalo::glyphWithNormalHalo_vertex",
    "GlyphWithNormalHalo::glyphWithNormalHalo_fragment",
    "Icon::icon_vertex",
    "Icon::icon_fragment",
    "Icon::shadow_vertex",
    "Icon::shadow_fragment",
    "HillshadeFillMask::hillshadeFillMask_vertex",
    "HillshadeFillMask::hillshadeFillMask_fragment",
    "Hillshade::hillshade_vertex",
    "Hillshade::hillshade_fragment",
    "GlowAlpha::glowAlpha_vertex",
    "GlowAlpha::glowAlpha_fragment",
    "Glow::glow_vertex",
    "Glow::glow_fragment",
    "Line::line_vertex",
    "Line::line_fragment",
];
pub(super) fn is(p: usize) -> bool {
    (FIRST..FIRST + NAMES.len()).contains(&p)
}

fn slot(i: AbiInt) -> Result<usize> {
    match i {
        AbiInt::Const(n) if n < 8 => Ok(n as usize),
        _ => Err("vector resource index"),
    }
}
pub(super) fn check(e: &air::Entry, vertex: bool) -> Result<()> {
    if vertex {
        if !matches!(e.ep.stage, Stage::Vertex { patch: None })
            || e.ep.outputs.is_empty()
            || e.ep.outputs.len() > 9
        {
            return Err("vector vertex");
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
        return Err("vector fragment");
    }
    for p in &e.ep.params {
        if p.param >= 32 {
            return Err("vector argument");
        }
        match &p.role {
            P::VertexInput { location } if vertex => {
                slot(location.index)?;
            }
            P::Builtin(Builtin::Position(_)) if !vertex => {}
            P::FragmentInput(_) if !vertex && (1..=8).contains(&p.param) => {}
            P::Buffer(b) if matches!(p.ty.size, Some(1..=512)) => {
                slot(b.location.index)?;
            }
            P::Texture(t) => {
                slot(t.location.index)?;
            }
            P::Sampler { location } => {
                slot(location.index)?;
            }
            P::ColorInput {
                index: AbiInt::Const(0),
                ..
            } if !vertex && matches!(p.param, 2 | 3) => {}
            _ => return Err("vector argument role"),
        }
    }
    Ok(())
}
impl Shader<'_> {
    pub(super) fn vector_header(&self, slots: &mut Slots) -> Result<String> {
        let fun = self.e.module.func(self.e.func).ok_or("vector function")?;
        let Type::Function { params, ret, .. } = self.ty(fun.ty)? else {
            return Err("vector signature");
        };
        let mut code = String::new();
        if self.vertex {
            let Type::Struct { fields, .. } = self.ty(*ret)? else {
                return Err("vector output");
            };
            if fields.is_empty() || fields.len() > 9 {
                return Err("vector varying count");
            }
            code.push_str("struct AirVertex {\n");
            for (i, t) in fields.iter().enumerate() {
                let io = if i == 0 {
                    "@builtin(position)".to_string()
                } else {
                    format!("@location({})", i - 1)
                };
                writeln!(code, "{io} f{i}:{},", self.name(*t)?).unwrap();
            }
            code.push_str("}\n@vertex fn vs(");
        } else {
            code.push_str("@fragment fn fs(");
        }
        for p in &self.e.ep.params {
            let i = p.param;
            let io = match &p.role {
                P::VertexInput { location } => format!("@location({})", slot(location.index)?),
                P::Builtin(Builtin::Position(_)) => "@builtin(position)".to_string(),
                P::FragmentInput(_) => format!("@location({})", i - 1),
                _ => continue,
            };
            let ty = self.name(*params.get(i as usize).ok_or("vector input")?)?;
            write!(code, "{io} a{i}:{ty},").unwrap();
        }
        let fetch = self
            .e
            .ep
            .params
            .iter()
            .find(|p| matches!(p.role, P::ColorInput { .. }))
            .map(|p| p.param);
        if let Some(i) = fetch {
            if !matches!((self.profile, i), (HILLSHADE, 3) | (GLOW_ALPHA, 2)) {
                return Err("unexpected map color input");
            }
            slots[8] |= 1 << 16;
            code.push_str("@builtin(sample_index) sample:u32");
        }
        code.push_str(if self.vertex {
            ")->AirVertex {\n"
        } else {
            ")->@location(0) vec4f {\n"
        });
        if let Some(i) = fetch {
            writeln!(
                code,
                "let a{i}=quantizeToF16(textureLoad(mapPrior,vec2i(a0.xy),i32(sample)));"
            )
            .unwrap();
        }
        code.push_str("var pc=0u;var prev=0u;\n");
        if self.profile == SHADOW {
            code.push_str("var corners:array<vec2f,4>;\n");
        }
        Ok(code)
    }
    fn vector_param(&self, i: usize) -> Result<&air::abi::ParamBinding> {
        self.e
            .ep
            .params
            .iter()
            .find(|p| p.param as usize == i)
            .ok_or("vector resource")
    }
    pub(super) fn vector_base(&self, i: usize) -> Result<Address> {
        let p = self.vector_param(i)?;
        let P::Buffer(b) = &p.role else {
            return Err("vector buffer");
        };
        let base = 512 * (slot(b.location.index)? + if self.vertex { 0 } else { 8 });
        Ok(Address {
            base,
            end: base + p.ty.size.ok_or("vector size")? as usize,
        })
    }
    pub(super) fn vector_sample(&self, c: &Call, slots: &mut Slots) -> Result<String> {
        let [
            Value::Arg(t),
            Value::Arg(s),
            uv,
            _,
            offset,
            mode,
            level,
            _,
            _,
        ] = &*c.args
        else {
            return Err("vector sample");
        };
        let P::Texture(tex) = &self.vector_param(t.index())?.role else {
            return Err("vector texture");
        };
        let P::Sampler { location } = &self.vector_param(s.index())?.role else {
            return Err("vector sampler");
        };
        let n = slot(tex.location.index)?;
        if n != slot(location.index)? || self.index(*offset)? != 0 {
            return Err("vector sample mode");
        }
        let lod = match self.index(*mode)? {
            0 => "0.0".to_string(),
            1 => self.val(*level)?,
            _ => return Err("vector lod"),
        };
        let stage = if self.vertex { 'V' } else { 'F' };
        slots[8] |= 1 << n;
        if self.vertex && n == 7 && lod == "0.0" {
            // Label transforms use an RGBA32Float lookup table. Nearest
            // sampling needs no optional float32-filterable device feature.
            let xy = self.val(*uv)?;
            return Ok(format!(
                "textureLoad(mapVTex7,clamp(vec2i({xy}*vec2f(textureDimensions(mapVTex7))),vec2i(0),vec2i(textureDimensions(mapVTex7))-vec2i(1)),0)"
            ));
        }
        slots[8] |= 1 << (8 + n);
        Ok(format!(
            "textureSampleLevel(map{stage}Tex{n},map{stage}Sampler{n},{},{lod})",
            self.val(*uv)?
        ))
    }
}
pub(super) fn is_stroke(profile: usize) -> bool {
    profile == FIRST + 6 || profile == FIRST + 8
}
pub(super) const SHADOW: usize = FIRST + 18;
impl Shader<'_> {
    pub(super) fn stack_gep<'a>(&self, ptr: Value, b: &'a Body) -> Option<&'a [Value]> {
        let Value::Inst(i) = ptr else { return None };
        let InstKind::Gep {
            base: Value::Inst(base),
            indices,
            ..
        } = &b.insts.get(i)?.kind
        else {
            return None;
        };
        matches!(b.insts.get(*base)?.kind, InstKind::Alloca { .. }).then_some(indices)
    }
    pub(super) fn corner(&self, ptr: Value, b: &Body) -> Result<String> {
        let [zero, i] = self.stack_gep(ptr, b).ok_or("shadow array")? else {
            return Err("shadow index");
        };
        if self.index(*zero)? != 0 {
            return Err("shadow offset");
        }
        Ok(format!("corners[min({},3u)]", self.val(*i)?))
    }
    // A stroke selects one of two width tables, then indexes the selected
    // table by style. Form the value of each bounded read before selecting.
    pub(super) fn stroke_load(
        &self,
        i: InstId,
        ty: TypeId,
        b: &Body,
        slots: &mut Slots,
    ) -> Result<String> {
        let mut table = |v: Value| -> Result<String> {
            let Value::Inst(a) = v else {
                return Err("style reference");
            };
            let InstKind::Gep {
                base,
                src_ty,
                indices,
                ..
            } = &b.insts.get(a).ok_or("style table")?.kind
            else {
                return Err("style address");
            };
            let [zero, f, index] = &**indices else {
                return Err("style indices");
            };
            let Type::Struct { fields, .. } = self.ty(*src_ty)? else {
                return Err("style block");
            };
            let field = *fields.get(self.index(*f)?).ok_or("style field")?;
            let Type::Array { len: 16, elem } = self.ty(field)? else {
                return Err("style count");
            };
            let (s, n) = self.shape(ty)?;
            if *elem != ty || !matches!(s, Type::Float) || !matches!(n, 1 | 4) {
                return Err("style type");
            }
            let addr = self.fixed_gep(*src_ty, *base, &[*zero, *f])?;
            if addr.base % 16 != 0 || addr.base + 16 * 4 * n as usize > addr.end {
                return Err("style range");
            }
            record_load(slots, addr.base, 16 * 4 * n as usize)?;
            let k = self.val(*index)?;
            let start = addr.base / 16;
            Ok(if n == 4 {
                format!("bitcast<vec4f>(metalData[{start}u+min({k},15u)])")
            } else {
                format!("bitcast<f32>(metalData[{start}u+min({k},15u)/4u][{k}%4u])")
            })
        };
        if let InstKind::Select { c, t, f, .. } = &b.insts.get(i).ok_or("style pointer")?.kind {
            Ok(format!(
                "select({},{},{})",
                table(*f)?,
                table(*t)?,
                self.val(*c)?
            ))
        } else {
            table(Value::Inst(i))
        }
    }
}

#[cfg(test)]
#[test]
fn vector_stage_ranges() {
    let mut slots = [0; 9];
    record_load(&mut slots, 1536 + 16, 16).unwrap();
    record_load(&mut slots, 1536 + 4, 4).unwrap();
    record_load(&mut slots, 4096 + 512, 2).unwrap();
    assert_eq!(slots, [0, 2, 0, 32, 0, 0, 0, 0, 0]);
    assert!(record_load(&mut slots, 511, 2).is_err());
    assert!(record_load(&mut slots, 8192, 4).is_err());
}
