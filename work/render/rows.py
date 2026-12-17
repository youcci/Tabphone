from pathlib import Path
src=Path('render/first.rs').read_text()
i=src.index('impl Scratch {')
src=src[:i]+'''// Two adjacent source rows always have different parity. Keep only a
// short run of texels for each, local to this span and its validated image.
#[derive(Clone, Copy, Default)]
struct RowWindow {
    row: usize,
    left: usize,
    end: usize,
    data: [u8; 32],
}
impl RowWindow {
    fn texels(
        &mut self, row: usize, l: usize, r: usize, bpp: usize,
        bounds: (usize,usize), run: i64,
        fetch: impl FnOnce(usize, &mut [u8]) -> Option<()>,
    ) -> Option<&[u8]> {
        if row != self.row || l < self.left || r >= self.end {
            let (left,end) = if run < 0 {
                ((r+1).saturating_sub((-run) as usize).max(bounds.0),r+1)
            } else {
                (l,(l+run as usize).min(bounds.1))
            };
            fetch(left*bpp,&mut self.data[..(end-left)*bpp])?;
            self.row=row;
            self.left=left;
            self.end=end;
        }
        Some(&self.data[(l-self.left)*bpp..(r+1-self.left)*bpp])
    }
}

'''+src[i:]
i=src.index('        // Flat scanlines')
j=src.index('            if bytes >',i)
src=src[:i]+'''        let a = x.at(0);
        let b = x.at(n - 1);
        let left = a.0.min(b.0);
        let end = a.1.max(b.1)+1;
        let mut lines = [RowWindow::default(); 2];
        let mut bytes = 0;
        let mut run = 2;
        if y.step == 0 {
            bytes = (end - left) * bpp;
'''+src[j:]
i=src.index('        }\n        for (i, p) in self.pair.chunks_exact_mut(20)')
src=src[:i]+'''        } else {
            // Prefetch along the direction of travel. Steep transforms
            // change rows rapidly, so avoid reading a full window there.
            run = (2 + 2*x.step.abs()/y.step.abs()).min(8);
            if x.step < 0 { run = -run; }
'''+src[i:]
src=src.replace('                let mut temp = [0; 8];\n','')
i=src.index('                    let span = &mut temp')
j=src.index('                };',i)
src=src[:i]+'''                    lines[row & 1].texels(row, l, r, bpp, (left,end), run, |offset, buf| {
                        read(bus, regs, base + row as u64 * pitch + offset as u64, buf)
                    })?
'''+src[j:]
Path('Vetro/crates/vetro-machine/src/blend.rs').write_text(src)
