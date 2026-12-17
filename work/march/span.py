from pathlib import Path
src=Path('Vetro/crates')
p=src/'vetro-jit/src/sys.rs'
s=Path('march/sys.rs').read_text().replace('''    /// Write to RAM only: `None` if it is not RAM, otherwise''','''    /// Validate and fault in a page-local RAM span without consuming
    /// its contents. Engines without a cheaper probe use the RAM read.
    fn ram_prepare(&mut self, pa: u64, len: usize) -> bool {
        len <= 4096 && self.ram_read(pa, &mut [0; 4096][..len])
    }
    /// Write to RAM only: `None` if it is not RAM, otherwise''',1)
p.write_text(s)
p=src/'vetro-machine/src/board.rs'
s=Path('march/board.rs').read_text().replace('''    pub fn read(&self, pa: u64, buf: &mut [u8]) -> bool {
        match self.range(pa, buf.len()) {
            Some(o) => {
                self.ensure(o, buf.len());
                self.bytes.load(o, buf);''','''    // Select the identical range for an ordinary read and a graphics
    // destination probe. A deferred restore can fault pages in here.
    #[inline]
    fn prepare(&self, pa: u64, len: usize) -> Option<usize> {
        let o = self.range(pa, len)?;
        self.ensure(o, len);
        Some(o)
    }

    pub fn read(&self, pa: u64, buf: &mut [u8]) -> bool {
        match self.prepare(pa, buf.len()) {
            Some(o) => {
                self.bytes.load(o, buf);''',1)
s=s.replace('''    fn ram_write(&mut self, pa: u64, data: &[u8]) -> Option<bool> {''','''    fn ram_prepare(&mut self, pa: u64, len: usize) -> bool {
        self.cell.ram.prepare(pa, len).is_some()
    }
    fn ram_write(&mut self, pa: u64, data: &[u8]) -> Option<bool> {''',1)
i=s.index('    /// The RAM in pieces (hash')
s=s[:i]+'''    #[test]
    fn preparing_a_span_matches_a_ram_read_without_changing_bytes() {
        let ram = Ram::new(8192);
        let before = vec![0x6d; 8192];
        assert!(ram.write(map::RAM_BASE, &before));
        for start in [map::RAM_BASE-1,map::RAM_BASE,map::RAM_BASE+4091,
                      map::RAM_BASE+8191,map::RAM_BASE+8192,u64::MAX] {
            for len in [1,2,4,8,4096] {
                let ready = ram.prepare(start, len).is_some();
                assert_eq!(ready,ram.read(start, &mut vec![0;len]));
            }
        }
        let mut after = vec![0;8192];
        assert!(ram.read(map::RAM_BASE, &mut after));
        assert_eq!(after,before);
    }

'''+s[i:]
p.write_text(s)
p=src/'vetro-machine/src/blend.rs'
s=Path('march/blend.rs').read_text().replace('    let mut scratch = [0; 4096];\n','',1).replace('!bus.phys.ram_read(pa, &mut scratch[..len])','!bus.phys.ram_prepare(pa, len)')
p.write_text(s)
