from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src/blend.rs')
s=Path('march/span.rs').read_text()
s=s.replace('    tiles: Vec<Tile>,','    tiles: Vec<Tile>,\n    verified: [Vec<u8>; 11],')
start=s.index('fn qualified(')
stop=s.index('fn fingerprint(',start)
import re
pairs=re.findall(r'        ([A-Z_]+) => \((0x[\da-f]+), (0x[\da-f]+(?:u64)?)\),',s[start:stop])
assert len(pairs)==10
s=s[:start]+'''impl Scratch {
    // All mappings are still checked for every invocation. Reuse an
    // earlier signature only after an exact byte comparison. Every
    // successful entry occupies its own slot for the life of this core.
    fn qualified(&mut self, bus: &mut impl SysBus, regs: &TranslationRegs, entry: u64) -> bool {
        let (slot, len, hash) = match entry {
'''+''.join(f'            {name} => ({i}, {n}, {h}),\n' for i,(name,n,h) in enumerate(pairs))+'''            // The exponent-to-bias table used by VIMAGE_PACK.
            0x247d1c4f0 => (10, 2048, 0xeb7f3bf6d4054b25),
            _ => return false,
        };
        let mut bytes = [0; 2048];
        let current = &mut bytes[..len];
        if read(bus, regs, entry, current).is_none() {
            return false;
        }
        let known = &mut self.verified[slot];
        if known.is_empty() {
            if fingerprint(current) != hash {
                return false;
            }
            known.extend_from_slice(current);
            return true;
        }
        current == known.as_slice()
    }
}
''' +s[stop:]
s=s.replace('!qualified(bus, regs,','!self.qualified(bus, regs,')
s=s.replace('''            let mut table = [0; 2048];
            read(bus, regs, 0x247d1c4f0, &mut table)?;
            if fingerprint(&table) != 0xeb7f3bf6d4054b25 {''','''            if !self.qualified(bus, regs, 0x247d1c4f0) {''')
s=s.replace('    verified: [Vec<u8>; 11],','    verified: [Vec<u8>; 11],\n    probe: Vec<u8>,').replace('''        let mut bytes = [0; 2048];
        let current = &mut bytes[..len];''','''        if self.probe.len()<len {
            self.probe.resize(len,0);
        }
        let current = &mut self.probe[..len];''')
src.write_text(s)
