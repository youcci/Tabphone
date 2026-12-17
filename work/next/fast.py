from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src')
p=src/'sys.rs'
s=p.read_text()
Path('next/sys.orig').write_text(s)
s=s.replace('    /// Last context number handed out.',"""    /// The common case is a run in the same address space, sometimes
    /// separated by a kernel entry. Keep one full tag per exception level.
    last_ctx: [Option<(u64, u64, u32)>; 2],
    /// Last context number handed out.""").replace('            next_id: 0,','            next_id: 0,\n            last_ctx: [None; 2],')
s=s.replace('    fn ctx(&mut self, fl: u8) -> u32 {\n        let key = (fl & 1, self.lo, self.hi);',"""    #[inline]
    fn ctx(&mut self, fl: u8) -> u32 {
        let el = fl & 1;
        if let Some((lo, hi, id)) = self.last_ctx[el as usize]
            && (lo, hi) == (self.lo, self.hi)
        {
            return id << CTX_SHIFT | fl as u32;
        }
        let key = (el, self.lo, self.hi);""").replace('        id << CTX_SHIFT | fl as u32\n','        self.last_ctx[el as usize] = Some((self.lo, self.hi, id));\n        id << CTX_SHIFT | fl as u32\n')
s=s.replace('self.cache.ids.clear();','self.cache.ids.clear();\n        self.cache.last_ctx = [None; 2];').replace('                let ctx = self.cache.ctx(fl);\n                if let Some(max)', '                if let Some(max)')
import re
s,n=re.subn(r'let mut s = JitState::from_cpu_sys\(cpu\);\s+s.ctx = ctx;\s+s.limit = budget - done;\s+s.store\(m, at\);','JitState::enter(m, at, cpu, ctx, budget - done);',s)
assert n==2
s=s.replace('JitState::load(self.engine.memory(), at).to_cpu_sys(cpu);','JitState::leave(self.engine.memory(), at, cpu);')
s=s.replace('    #[test]\n    fn jump_range_index_matches_full_scan()',"""    #[test]
    fn context_hint_checks_both_bases_and_preserves_flags() {
        let mut c: Cache<()> = Cache::new(64, 16);
        let user = c.ctx(0);
        let kernel = c.ctx(1);
        assert_ne!(user >> CTX_SHIFT, kernel >> CTX_SHIFT);
        assert_eq!(c.ctx(2), user | 2);
        c.lo = 0x3000;
        assert_ne!(c.ctx(0), user);
        c.lo = 0;
        c.hi = 0x4000;
        assert_ne!(c.ctx(0), user);
        c.hi = 0;
        assert_eq!(c.ctx(0), user);
    }

    #[test]
    fn jump_range_index_matches_full_scan()""")
p.write_text(s)
p=src/'state.rs'
s=p.read_text()
Path('next/state.orig').write_text(s)
s=s.replace('impl JitState {',"""impl JitState {
    /// Borrow the active register file in place. Avoid clearing and copying
    /// the 512-byte vector bank on scalar-only runs. The first SIMD access
    /// calls vsync_in before reading that bank. The engine is not running
    /// while this borrow is live.
    #[cfg(target_endian = "little")]
    fn in_place(mem: &mut [u8], at: usize) -> Option<&mut Self> {
        let ptr = mem[at..at + off::SIZE].as_mut_ptr().cast::<Self>();
        if !ptr.is_aligned() {
            return None;
        }
        // SAFETY: JitState contains only unsigned integers and arrays, every
        // bit pattern is valid. The slice covers exactly the repr(C) object
        // and the pointer is aligned. The borrow cannot outlive the slice.
        const { assert!(size_of::<JitState>() == off::SIZE) };
        Some(unsafe { &mut *ptr })
    }

    pub(crate) fn enter(mem: &mut [u8], at: usize, cpu: &Cpu, ctx: u32, limit: u64) {
        #[cfg(target_endian = "little")]
        if let Some(s) = Self::in_place(mem, at) {
            s.set_scalar(cpu, ctx, limit);
            return;
        }
        let mut s = Self::default();
        s.set_scalar(cpu, ctx, limit);
        s.store(mem, at);
    }

    pub(crate) fn leave(mem: &mut [u8], at: usize, cpu: &mut Cpu) {
        #[cfg(target_endian = "little")]
        if let Some(s) = Self::in_place(mem, at) {
            s.to_cpu_sys(cpu);
            return;
        }
        Self::load(mem, at).to_cpu_sys(cpu);
    }

    fn set_scalar(&mut self, cpu: &Cpu, ctx: u32, limit: u64) {
        self.ctx = ctx;
        self.limit = limit;
        self.steps = 0;
        self.exit_detail = 0;
        self.entry = 0;
        self.v_valid = 0;
        self.fk = 0;
        self.fa = 0;
        self.fb = 0;
        self.fr = 0;
        self.time_base = 0;
        self.cntvoff = 0;
        self.time_ok = 0;
        self.utlb = 0;
        self.dispatches = 0;
        self.copy_core(cpu);
        self.copy_system(cpu);
    }

    pub fn from_cpu(cpu: &Cpu) -> Self {
        let mut s = Self::default();
        s.copy_core(cpu);
        s
    }
""",1).replace('    pub fn from_cpu(cpu: &Cpu) -> Self {\n        let (mon_valid','    fn copy_core(&mut self, cpu: &Cpu) {\n        let (mon_valid')
s=s.replace('    pub fn from_cpu_sys(cpu: &Cpu) -> Self {','''    pub fn from_cpu_sys(cpu: &Cpu) -> Self {
        let mut s = Self::default();
        s.set_scalar(cpu, 0, 0);
        s
    }

    fn copy_system(&mut self, cpu: &Cpu) {''')
for start in ['    fn copy_core(', '    fn copy_system(']:
 a=s.index('        JitState {',s.index(start))
 b=s.index('\n        }',a)+len('\n        }')
 lines=[]
 for line in s[a:b].splitlines()[1:-1]:
    field=line.strip().rstrip(',')
    if field.startswith('..'):continue
    k,sep,v=field.partition(': ')
    lines.append('        self.'+k+' = '+(v if sep else k)+';')
 s=s[:a]+'\n'.join(lines)+s[b:]
p.write_text(s)
