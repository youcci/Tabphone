from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src')
s=Path('milestone/small/sys.rs').read_text()
i=s.index('/// The known blocks, separate')
s=s[:i]+'''/// Buckets of software TLB slots by their virtual 1 GiB range.
/// A slot can only be in one bucket. Reuse relinks the same node.
/// Full or permission-only flushes can leave empty slots on a list:
/// the live tag is authoritative, and every refill relinks the node.
#[derive(Clone,Copy,Default)]
struct Link { prev:u16, next:u16 }
struct DataIndex {
    links: Box<[Link]>,
}
impl DataIndex {
    const SLOTS:usize=(area::TLB_TABLES*area::TLB_ENTRIES) as usize;
    const HEADS:usize=512;
    fn new()->Self{
        const { assert!(Self::SLOTS+Self::HEADS <= u16::MAX as usize); }
        Self{ links:vec![Link::default(); 1+Self::SLOTS+Self::HEADS].into_boxed_slice() }
    }
    fn head(va:u64)->usize {
        let v=((va&RANGE)>>30) as u32;
        1+Self::SLOTS+(v.wrapping_mul(0x9e3779b1)>>23) as usize
    }
    fn unlink(&mut self, n:usize) {
        let Link{prev,next}=self.links[n];
        if prev!=0{
            self.links[prev as usize].next=next;
            if next!=0 {self.links[next as usize].prev=prev;}
            self.links[n]=Link::default();
        }
    }
    fn insert(&mut self, va:u64, i:usize){
        let n=i+1;
        self.unlink(n);
        let h=Self::head(va);
        let next=self.links[h].next;
        self.links[n]=Link{prev:h as u16,next};
        if next!=0 {self.links[next as usize].prev=n as u16;}
        self.links[h].next=n as u16;
    }
    fn invalidate(&mut self, range:u64, m:&mut [u8], base:usize, victims:&mut [u64], stats:&mut SysJitStats){
        let mut n=self.links[Self::head(range)].next as usize;
        while n!=0 {
            let i=n-1;
            let next=self.links[n].next as usize;
            stats.tlb_scanned+=1;
            let tag=state::read_u64(m,base+i*16,0);
            if tag==area::TLB_INVALID || (tag&RANGE)==range {
                if tag!=area::TLB_INVALID{
                    victims[i]=tag;
                    state::write_u64(m,base+i*16,0,area::TLB_INVALID);
                    stats.flushed_entries+=1;
                }
                self.unlink(n);
            }
            n=next;
        }
    }
}

'''+s[i:]
s=s.replace('    jump_index: JumpIndex,','    jump_index: JumpIndex,\n    data_index:DataIndex,').replace('            jump_index: JumpIndex::new(),','            jump_index: JumpIndex::new(),\n            data_index:DataIndex::new(),')
s=s.replace('mem.copy_within(e..e + 16, e2);','mem.copy_within(e..e + 16, e2);\n                    self.cache.data_index.insert(old,(e2-at-area::TLB as usize)/16);')
s=s.replace('            mem[e..e + 8].copy_from_slice(&vpage.to_le_bytes());','            self.cache.data_index.insert(vpage,(e-at-area::TLB as usize)/16);\n            mem[e..e + 8].copy_from_slice(&vpage.to_le_bytes());')
a=s.index('        let hit = |va: u64|',s.index('    fn invalidate_ranges('))
b=s.index('            self.cache.jump_index.invalidate(',a)
s=s[:a]+'''        for &range in ranges {
            let c=&mut self.cache;
            c.data_index.invalidate(range,m,at+area::TLB as usize,&mut c.victims,&mut c.stats);
'''+s[b:]
i=s.index('    #[test]\n    fn user_copy_rebinds')
s=s[:i]+'''    #[test]
    fn data_range_index_matches_full_scan_after_slot_reuse_and_eviction(){
        let mut ix=DataIndex::new();
        let mut stats=SysJitStats::default();
        let mut victims=vec![0;DataIndex::SLOTS];
        let mut mem=vec![0u8;DataIndex::SLOTS*16];
        let mut tags=vec![area::TLB_INVALID;DataIndex::SLOTS];
        for i in 0..tags.len(){state::write_u64(&mut mem,16*i,0,area::TLB_INVALID);}
        let mut v=1234567u64;
        for sweep in 0..64 {
            for j in 0..972 {
                v=v.wrapping_mul(6364136223846793005).wrapping_add(1);
                let idx=((v>>32) as usize)%tags.len();
                let tag=((v>>56)<<30) | ((v&1)<<55) | (v&0x3ffff000);
                tags[idx]=if j%19==0 {area::TLB_INVALID}else{ix.insert(tag,idx);tag};
                state::write_u64(&mut mem,16*idx,0,tags[idx]);
            }
            let target=tags[(v>>32) as usize%tags.len()]&RANGE;
            ix.invalidate(target,&mut mem,0,&mut victims,&mut stats);
            for (i,t) in tags.iter_mut().enumerate(){
                if *t&RANGE==target {*t=area::TLB_INVALID;}
                assert_eq!(state::read_u64(&mem,i*16,0),*t,"sweep {sweep}, index {i}");
            }
        }
        assert!(stats.flushed_entries>500);
        assert!(stats.tlb_scanned<64*DataIndex::SLOTS as u64/4);
    }

    #[test]
    fn kernel_banks_match_roots_and_flush_watched_stores(){
        let mut cpu=Cpu::new();
        cpu.reset_system(SysConfig::default());
        let mut c: Cache<()>=Cache::new(1,16);
        let mut m=vec![0u8;16+area::SIZE as usize];
        for i in 0..DataIndex::SLOTS {state::write_u64(&mut m,16+area::TLB as usize+16*i,0,area::TLB_INVALID);}
        let mut host=SysHost{cache:&mut c, mmu:&mut Mmu::new(Mmu::PA_BITS_CORTEX_A53),phys:&mut TestRam,v:&cpu.v,regs:translation_regs(&cpu),el:1,fl:1,dispatch_half:1,ram:Some((0x1000,0x8000,0x5000))};
        let va=0xffff_8000_0040_1000;
        let slot=|m:&[u8],write| 16+area::tlb(1,write) as usize+state::read_u32(m,16,area::KERNEL_BASE) as usize+16;
        for (root,hit) in [(7,false),(8,false),(7,true),(9,false),(8,false)]{
            host.cache.hi=root<<12;
            host.cache.bind_tables(&mut m,1);
            let e=slot(&m,false);
            assert_eq!(state::read_u64(&m,e,0)==va,hit);
            if hit { assert_eq!(state::read_u64(&m,e,8).wrapping_add(va),0x8000+root*4096); }
            assert!(host.fill(&mut m,va,0x1000+root*4096,false,true,1));
            assert!(host.fill(&mut m,va,0x1000+root*4096,true,true,1));
        }
        for g in 0..6{host.cache.flush_group(&mut m,g,true);}
        for root in [9,8]{
            host.cache.hi=root<<12;
            host.cache.bind_tables(&mut m,1);
            assert_eq!(state::read_u64(&m,slot(&m,true),0),area::TLB_INVALID);
            assert_eq!(state::read_u64(&m,slot(&m,false),0),va);
        }
    }

'''+s[i:]
s=s.replace('dispatch_half:1,ram:Some((0x1000,0x8000,0x5000))','dispatch_half:1,ram:Some((0x1000,0x8000,0x10000))')
(src/'sys.rs').write_text(s)
