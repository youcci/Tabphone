from pathlib import Path
src=Path('orbit/exec.rs').read_text()
a=src.index('        match self.execute(insn')
b=src.index('        if let Insn::Svc',a)
src=src[:a]+'''        if self.execute_register::<false>(insn) {
            return Ok(());
        }
        self.execute_other(insn, raw, mem)?;
        self.pc = pc.wrapping_add(4);
'''+src[b:]
a=src.index('    /// Returns `Some(target)`')
b=src.index('        let pc = self.pc;',a)
src=src[:a]+'''    /// Execute an integer register operation or branch, including PC update.
    /// No data translation or environment is needed. A miss changes nothing.
    /// Only taken branches apply the system's top byte rule.
    pub(crate) fn execute_register<const SYSTEM: bool>(&mut self, insn: Insn) -> bool {
'''+src[b:]
a=src.index('        match insn {',a)
b=src.index('            Insn::Svc',a)
block=src[a:b]
import re
kinds=re.findall(r'^            Insn::(\w+) \{',block,flags=re.M)
block=block.replace('        match insn {','''        let branch = |cpu: &mut Self, target: u64| {
            cpu.pc = if SYSTEM { cpu.branch_addr(target) } else { target };
            true
        };
        match insn {''')
block=block.replace('return Ok(Some(pc.wrapping_add(offset as u64)));','return branch(self, pc.wrapping_add(offset as u64));').replace('return Ok(Some(target));','return branch(self, target);')
assert 'return Ok' not in block
src=src[:a]+block.rstrip()+'''
            _ => return false,
        }
        self.pc = pc.wrapping_add(4);
        true
    }

    /// The remaining instructions can access memory or take an exception.
    pub(crate) fn execute_other<M: Memory>(&mut self, insn: Insn, raw: u32, mem: &mut M) -> Result<(), Exception> {
        let pc = self.pc;
        match insn {
            '''+'\n            | '.join('Insn::'+kind+' { .. }' for kind in kinds)+''' => unreachable!("handled by execute_register"),
'''+src[b:]
src=src.replace('        Ok(None)\n    }\n\n    // FEAT_LSE', '        Ok(())\n    }\n\n    // FEAT_LSE')
Path('Vetro/crates/vetro-cpu/src/exec.rs').write_text(src)
s=Path('orbit/step.rs').read_text()
s=s.replace('        if let Some(ev) = self.exec_system', '''        if self.execute_register::<true>(insn) {
            return SysEvent::Executed;
        }
        if let Some(ev) = self.exec_system''').replace('        if is_system(&insn)', '''        // Cold runs already checked the fetch. Only construct a SysMem
        // and copy the translation registers for the remaining instructions.
        if self.execute_register::<true>(insn) {
            return Some(SysEvent::Executed);
        }
        if is_system(&insn)''')
a=s.index('        match self.execute(insn')
b=s.index('                if let Insn::Svc',a)
s=s[:a]+'''        match self.execute_other(insn, raw, mem) {
            Ok(()) => {
                self.pc = pc.wrapping_add(4);
'''+s[b:]
Path('Vetro/crates/vetro-cpu/src/sys/step.rs').write_text(s)
