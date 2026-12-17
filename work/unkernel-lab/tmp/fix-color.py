from pathlib import Path
p=Path('../metal-bridge/src/lib.rs')
s=Path('tmp/gamma0/lib.rs').read_text()
a="""                end: 592,"""
b="""                // Up to 32 packed half4s for consecutive transforms.
                // The load footprint, rounded to whole half4s, controls
                // the actual copy from the guest binding.
                end: 464 + 32 * 8,"""
assert s.count(a)==1
s=s.replace(a,b)
a="""            // QuartzCore iterates over RGB or RGBA. Validate the stack"""
b="""            // Color transfer may branch once per channel. A conditional
            // has one or two forward arms, each going straight to the
            // latch. Keep the existing self-loop and glass cases intact.
            let span = from.index().checked_sub(f.index()).ok_or("loop direction")?;
            if self.fixed && span != 0 {
                let terminator = |id: usize| {
                    b.blocks.get(BlockId::new(id as u32))?.inst_ids().next_back().and_then(inst)
                };
                let Some(I::CondBr { t: left, f: right, hints: None, .. }) = terminator(f.index())
                else {
                    return Err("color loop branch");
                };
                let destinations = [left.index().min(right.index()), left.index().max(right.index())];
                if !matches!(span, 2 | 3)
                    || destinations != [f.index() + 1, f.index() + 2]
                    || !(f.index() + 1..from.index()).all(|i|
                        matches!(terminator(i), Some(I::Br { dest, .. }) if *dest == from))
                    || t.index() != from.index() + 1
                {
                    return Err("color loop arms");
                }
            }
            // QuartzCore iterates over RGB or RGBA. Validate the stack"""
assert s.count(a)==1
s=s.replace(a,b)
s=s.replace("""                && matches!(inst(*p), Some(I::Alloca { .. }))
                && from == *f
""","""                && matches!(inst(*p), Some(I::Alloca { .. }))
""")
s=s.replace('if (*f != from && f.index() + 2 != from.index())','if (!self.fixed && !matches!(span, 0 | 2))')
a="""            if from != to
                && (blocks.get(i + 1).map(|x| x.index()) != Some(to.index() + 1)
                    || blocks.get(i + 2) != Some(&from))
"""
b="""            if !(to.index()..=from.index())
                .enumerate()
                .all(|(offset, expected)| blocks.get(i + offset).map(|x| x.index()) == Some(expected))
"""
assert s.count(a)==1
s=s.replace(a,b)
p.write_text(s)
for file,old,new in [('metal-pipeline.mjs','colorBytes?37:29','29+Math.ceil(colorBytes/16)'),('metal-render.mjs','pipe.colorBytes?592:', 'pipe.colorBytes?464+16*Math.ceil(pipe.colorBytes/16):')]:
 p=Path('../app')/file
 s=Path('tmp/gamma0',file).read_text()
 assert s.count(old)==1
 p.write_text(s.replace(old,new))
