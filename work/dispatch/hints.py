from pathlib import Path
import sys
if 'main' in sys.argv:
 src=Path('Vetro/crates/vetro-jit/src')
else:
 exec(Path('chron/stats.py').read_text().split('code=Path')[0])
 src=base/'Vetro/crates/vetro-jit/src'
s=Path('dispatch/share.rs').read_text()
s=s.replace('    inner: Mutex<Inner>,','''    inner: Mutex<Inner>,
    // Lossy publication hints. Never authorize execution from this table.
    hints: Box<[AtomicU32]>,''').replace('        Self::default()', '''        Self {
            hints: (0..1 << 18).map(|_| AtomicU32::new(0)).collect(),
            ..Self::default()
        }''').replace('    fn lock(&self)', '''    fn hint(&self, pc:u64, flags:u8) -> Option<(&AtomicU32,u32)> {
        let hash=((pc >> 2) ^ (flags as u64) << 57).wrapping_mul(0x9E37_79B9_7F4A_7C15);
        self.hints.get((hash >> 46) as usize).map(|slot|(slot, (hash >> 14) as u32 | 1))
    }

    /// Check only whether to try translating sooner. Publication races,
    /// withdrawals and hash collisions can affect the decision. Actual
    /// adoption still requires an exact match in the locked registry.
    pub(crate) fn offered(&self, pc:u64, flags:u8) -> bool {
        self.hint(pc,flags).is_some_and(|(slot, tag)| slot.load(Ordering::Relaxed)==tag)
    }

    fn lock(&self)''').replace('                keys.push(k);','''                keys.push(k);
                if let Some((slot, tag))=self.hint(pc,fl) {
                    slot.store(tag,Ordering::Relaxed);
                }''')
(src/'share.rs').write_text(s)
s=Path('dispatch/sys.rs').read_text()
a=s.index('    /// The registry of the code shared with the other cores')
b=s.index('    /// Modules published by other cores',a)
field=s[a:b]
s=(s[:a]+s[b:]).replace('    hot_threshold: u32,',field+'    hot_threshold: u32,',1).replace('            share: None,\n','').replace('            hot_threshold,','            share: None,\n            hot_threshold,',1)
s=s.replace('self.share =','self.cache.share =').replace('self.share.as_ref()','self.cache.share.as_ref()').replace('self.share.is_some()','self.cache.share.is_some()').replace('&self.share\n','&self.cache.share\n')
s=s.replace('    /// A key in the front has neither', '''    // Check only twice while a cold key is in the front. A hit advances
    // its visit count to the normal promotion boundary. Full lookup must
    // still translate the current PC, watch the page and check the words.
    fn offered(&self, seen:u32, key:Key) -> bool {
        matches!(seen, 7 | 31) && self.share.as_ref().is_some_and(|s|s.offered(key.0,key.1))
    }

    /// A key in the front has neither''')
s=s.replace('if f.key() != key || f.seen + 1 >= self.hot_threshold {','if f.key() != key || f.seen + 1 >= self.hot_threshold || Self::offered(&self.share, f.seen,key) {')
s=s.replace('fn offered(&self, seen:u32, key:Key)','fn offered(share:&Option<std::sync::Arc<CodeShare>>, seen:u32, key:Key)').replace('&& self.share.as_ref().is_some_and(|s|s.offered','&& share.as_ref().is_some_and(|s|s.offered')
s=s.replace('                if f.seen + 1 < threshold {','''                if f.seen + 1 < threshold && Self::offered(&self.share, f.seen,key) {
                    f.seen = threshold-1;
                }
                if f.seen + 1 < threshold {''')
(src/'sys.rs').write_text(s)
