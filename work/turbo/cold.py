from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src')
p=src/'machine.rs'
s=Path('turbo/machine.rs').read_text()
a=s.index('        let ram = self.board.ram();',s.index('    fn step_plain('))
b=s.index('        let old_el',a)
fn=s[a:b].replace('        let ram = self.board.ram();','        let old_pc = cpu.pc;\n        let ram = phys.cell.ram();').replace('self.mmu','mmu').replace('&mut mmu, &mut phys','mmu, phys').replace('self.cpu.','cpu.')
s=s[:a]+'''        let raw = CodePage::fetch(code, &self.cpu, &mut self.mmu, &mut phys)?;
'''+s[b:]
a=s.index('/// Largest guest CPU speed')
s=s[:a]+'''impl CodePage {
    /// Retain the translation only across consecutive plain steps.
    /// Always read the current instruction word, including on a hit.
    #[inline]
    fn fetch(code: &mut Option<Self>, cpu: &Cpu, mmu: &mut Mmu, phys: &mut Phys<'_>) -> Option<u32> {
'''+fn+'''        Some(raw)
    }
}

'''+s[a:]
p.write_text(s)
p=src/'machine/parallel.rs'
s=Path('turbo/parallel.rs').read_text()
a=s.index('    /// Runs up to `left` instructions (one stretch).')
s=s[:a]+'''    /// Reuse a translation during a straight-line run below the JIT
    /// threshold. The caller still checks interrupts, timers, requests
    /// and barriers for every instruction. A non-plain step always goes
    /// through the full interpreter with a fresh translation.
    #[inline]
    fn cold_step(&mut self, cell: &BoardCell, code: &mut Option<super::CodePage>) -> Option<SysEvent> {
        let mut phys = Phys { cell, core: self.idx, consumer: self.idx, waits: &mut self.waits, mmio: false };
        let raw = super::CodePage::fetch(code, &self.cpu, &mut self.mmu, &mut phys)?;
        let mut bus = MmuBus::new(&mut self.mmu, &mut phys);
        let ev = self.cpu.exec_plain(&mut bus, raw)?;
        if phys.mmio || ev != SysEvent::Executed {
            *code = None;
        }
        Some(ev)
    }

'''+s[a:]
a=s.index('        while done < left {',s.index('    fn stretch('))
s=s[:a]+'''        let mut code = None;
'''+s[a:]
a=s.index('            let ev = {',s.index('    fn stretch('))
b=s.index('                {\n                    crate::panel::instruction',a)
t=s[a:b]
t=t[:t.index('                #[cfg(target_arch')] 
s=s[:a]+'''            #[cfg(target_arch = "wasm32")]
            let bridge = matches!(
                old_pc,
                vetro_jit::sys::PANEL_BEGIN
                    | vetro_jit::sys::PANEL_CHANGED
                    | vetro_jit::sys::VIMAGE_OVER
                    | vetro_jit::sys::VIMAGE_EXPAND
            );
            #[cfg(not(target_arch = "wasm32"))]
            let bridge = false;
            let ev = if self.interp == Next::Cold
                && !bridge
                && self.jit_budget(cell, 1).is_some()
                && let Some(ev) = self.cold_step(cell, &mut code)
            {
                ev
            } else {
                code = None;
'''+t[t.index('                let mut phys'):]+'''                #[cfg(target_arch = "wasm32")]
                if bridge && event == SysEvent::Executed
'''+s[b:]
s=s.replace('''            } else {
                self.interp = Next::Jit;
            }
            match ev''','''            } else {
                self.interp = Next::Jit;
            }
            if self.interp != Next::Cold {
                code = None;
            }
            match ev''')
p.write_text(s)
