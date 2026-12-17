from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src')
p=src/'sys.rs';s=p.read_text()
a=s.index('struct FrontSlot {')
b=s.index('fn front_index(',a)
s=s[:a]+'''struct FrontSlot {
    pc: u64,
    seen: u32,
    fl: u8,
}

impl FrontSlot {
    /// No key: the flags of a real key are below 0x80 ([`flags`]).
    const EMPTY: FrontSlot = FrontSlot { pc: 0, fl: 0xff, seen: 0 };

    fn key(self) -> Key {
        (self.pc,self.fl)
    }
}

/// 16 bytes each. A larger front keeps cold addresses from repeatedly
/// moving into the (much larger) map during application startup.
const FRONT_SLOTS: usize = 1 << 16;
const ONE_SLOTS: usize = 1024;

'''+s[b:]
s=s.replace('f.key == key','f.key() == key').replace('FrontSlot { key, seen }','FrontSlot { pc: key.0, fl: key.1, seen }').replace('old.key != FrontSlot::EMPTY.key','old.key() != FrontSlot::EMPTY.key()').replace('blocks.insert(old.key,','blocks.insert(old.key(),').replace('c.front[slot].key;', 'c.front[slot].key();').replace('c.front[front_index(in_front)].key,','c.front[front_index(in_front)].key(),')
s=s.replace('    front: Box<[FrontSlot]>,','''    front: Box<[FrontSlot]>,
    /// Untranslated first instructions by PC, complete context and
    /// translation generation. A hit still executes the real instruction
    /// in the interpreter, including its fetch and permission checks.
    one: Box<[(u64,u32,u32)]>,''')
s=s.replace('            front: vec![FrontSlot::EMPTY; FRONT_SLOTS].into_boxed_slice(),','''            front: vec![FrontSlot::EMPTY; FRONT_SLOTS].into_boxed_slice(),
            one: vec![(0,0,0);ONE_SLOTS].into_boxed_slice(),''')
s=s.replace('        let e = match self.blocks.entry(key) {','''        let one = front_index(key) & (ONE_SLOTS - 1);
        if self.one[one] == (pc,ctx,generation) {
            self.stats.look_one += 1;
            return Look::One;
        }
        let e = match self.blocks.entry(key) {''')
s=s.replace('''                None => {
                    stats.look_one += 1;
                    Look::One''','''                None => {
                    self.one[one] = (pc,ctx,generation);
                    stats.look_one += 1;
                    Look::One''')
s=s.replace('        let seen = self.take_front(key);','''        self.one[front_index(key) & (ONE_SLOTS - 1)] = (0,0,0);
        let seen = self.take_front(key);''')
s=s.replace('            self.cache.next_id = 0;', '''            self.cache.one.fill((0,0,0));
            self.cache.next_id = 0;''')
s=s.replace('''        self.cache.inval_gen = self.cache.inval_gen.wrapping_add(1);''','''        self.cache.inval_gen = self.cache.inval_gen.wrapping_add(1);
        if self.cache.inval_gen == 0 {
            self.new_epoch();
        }''')
p.write_text(s)
