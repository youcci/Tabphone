from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src')
s=Path('sprint/share.rs').read_text().replace('    inner: Mutex<Inner>,','''    inner: Mutex<Inner>,
    hints: Hints,''')
s=s.replace('impl CodeShare {','''// Lossy index for cold code only. A hint can reduce the time before
// looking for a published region. It cannot provide a translation or
// permission to execute one. Stale and colliding hints are harmless.
struct Hints(Box<[AtomicU32]>);

impl Default for Hints {
    fn default() -> Self {
        Self((0..1<<18).map(|_| AtomicU32::new(0)).collect())
    }
}

impl CodeShare {
    #[inline]
    fn hint(&self, pc: u64, fl: u8) -> (&AtomicU32, u32) {
        let hash = ((pc >> 2) ^ (fl as u64) << 57).wrapping_mul(0x9E37_79B9_7F4A_7C15);
        (&self.hints.0[(hash >> 46) as usize], ((hash >> 14) as u32) | 1)
    }

    #[inline]
    pub(crate) fn suggested(&self, pc: u64, fl: u8) -> bool {
        let (slot, tag) = self.hint(pc, fl);
        slot.load(Ordering::Relaxed) == tag
    }
''').replace('                keys.push(k);','''                keys.push(k);
                let (slot, tag) = self.hint(pc, fl);
                slot.store(tag, Ordering::Relaxed);''')
(src/'share.rs').write_text(s)
s=Path('sprint/sys.rs').read_text()
a=s.index('    /// The registry of the code shared with the other cores')
b=s.index('    /// Modules published',a)
h=s[a:b]
s=(s[:a]+s[b:]).replace('struct Cache<M> {\n','struct Cache<M> {\n'+h).replace('            share: None,\n','').replace('            jump_index: JumpIndex::new(),','            share: None,\n            jump_index: JumpIndex::new(),')
s=s.replace('self.share ', 'self.cache.share ').replace('self.share.','self.cache.share.').replace('&self.share\n','&self.cache.share\n')
a=s.index('    /// A key in the front')
s=s[:a]+'''    // A region another core has already compiled can be worth looking
    // up sooner. Discovery still reads live guest RAM, checks the MMU
    // and watches the page. Adoption requires the full instruction key.
    #[inline]
    fn threshold(&self, key: Key) -> u32 {
        if self.hot_threshold > 4 && self.share.as_ref().is_some_and(|s| s.suggested(key.0,key.1)) {
            4
        } else {
            self.hot_threshold
        }
    }

'''+s[a:]
s=s.replace('        let f = &mut self.front[front_index(key)];\n        if f.key() != key || f.seen + 1 >= self.hot_threshold {','        let threshold = self.threshold(key);\n        let f = &mut self.front[front_index(key)];\n        if f.key() != key || f.seen + 1 >= threshold {')
s=s.replace('let threshold = self.hot_threshold;\n        let generation = self.inval_gen;', 'let threshold = self.threshold((pc,fl));\n        let generation = self.inval_gen;')
(src/'sys.rs').write_text(s)
