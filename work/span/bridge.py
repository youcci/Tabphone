exec(open('chron/stats.py').read().split('code=Path')[0])
p=base/'Vetro/crates/vetro-jit/src/sys.rs'
s=p.read_text()
a=s.index('    fn profiling(&self)',s.index('pub trait SysJitDyn'))
s=s[:a]+'''    /// Counts a repeated entry to an uncompiled target. A miss does
    /// nothing, leaving promotion, validation and dispatch to run().
    fn continue_cold(&mut self,_cpu:&Cpu)->bool {false}
'''+s[a:]
a=s.index('    fn stats(&self)',s.index('impl<E: Engine> SysJitDyn for SysJit<E>'))
s=s[:a]+'''    fn continue_cold(&mut self,cpu:&Cpu)->bool {
        let fl=flags(target(cpu,self.yields,self.parallel));
        if !self.cache.still_cold((cpu.pc,fl)){return false;}
        self.cache.stats.calls+=1;
        self.cache.stats.run_cold+=1;
        true
    }
'''+s[a:]
p.write_text(s)
p=base/'Vetro/crates/vetro-machine/src/machine/parallel.rs'
s=p.read_text()
a=s.index('            if self.interp == Next::Jit && self.jit.is_some()')
b=s.index('                let limit',a)
s=s[:a]+'''            if self.interp == Next::Jit && self.jit.is_some() && distance != 0 && self.plain_allowed(cell) {
                // A plain branch can transfer directly to another interpreted
                // block. Count it only after the normal request, interrupt and
                // clock checks. A full JIT entry still drains dirty code.
                if code.is_some() && self.jit.as_mut().unwrap().continue_cold(&self.cpu) {
                    self.interp = Next::Cold;
                }else{
                    code=None;
'''+s[b:]
a=s.index('            // One instruction in the interpreter.')
s=s[:a]+'''            }
'''+s[a:]
s=s.replace('''            if self.interp != Next::Cold {
                code = None;
            }
''','')
p.write_text(s)
