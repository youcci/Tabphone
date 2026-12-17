from pathlib import Path
src=Path('Vetro/crates')
def replace(path,a,b):
 s=path.read_text()
 assert s.count(a)==1,(a,s.count(a))
 path.write_text(s.replace(a,b))
step=src/'vetro-cpu/src/sys/step.rs'
replace(step,'        debug_assert_eq!(self.sys.mode, Mode::System, "step_system in user mode");','''        self.step_system_with_extension(bus, env, |_, _, _| false)
    }

    /// As in step_system, with an optional machine-specific implementation
    /// of undefined EL0 words. Run it only after normal interrupt, fetch,
    /// permission and execution-state checks. A declined word must leave
    /// state untouched, so it can still take its architectural exception.
    pub fn step_system_with_extension<B: SysBus + ?Sized, E: CpuEnv + ?Sized>(
        &mut self,
        bus: &mut B,
        env: &mut E,
        extension: impl FnOnce(&mut Self, &mut B, u32) -> bool,
    ) -> SysEvent {
        debug_assert_eq!(self.sys.mode, Mode::System, "step_system in user mode");''')
replace(step,'        if let Some(ev) = self.exec_system(insn, raw, &mut mem, env) {','''        if matches!(insn, Insn::Undefined) && el == 0 && extension(self, mem.bus, raw) {
            self.pc = pc.wrapping_add(4);
            return SysEvent::Executed;
        }
        if let Some(ev) = self.exec_system(insn, raw, &mut mem, env) {''')
lib=src/'vetro-machine/src/lib.rs'
replace(lib,'pub mod boot;','''pub mod boot;
#[cfg(any(test, target_arch = "wasm32"))]
pub mod carryseed;''')
for path in ['machine','machine/parallel']:
 f=src/f'vetro-machine/src/{path}.rs'
 name='event' if '/' in path else 'ev'
 replace(f,'        let ev = self.cpu.exec_plain(&mut bus, raw)?;', '''        #[cfg(target_arch = "wasm32")]
        if crate::carryseed::is_pacga(raw) {
            // The extension runs after the full interrupt and fetch checks.
            return None;
        }
        let ev = self.cpu.exec_plain(&mut bus, raw)?;''')
 replace(f,f'                let {name} = self.cpu.step_system(&mut bus, &mut env);',f'''                #[cfg(target_arch = "wasm32")]
                let {name} = self.cpu.step_system_with_extension(&mut bus, &mut env, crate::carryseed::execute);
                #[cfg(not(target_arch = "wasm32"))]
                let {name} = self.cpu.step_system(&mut bus, &mut env);''')
replace(src/'vetro-wasm/src/lib.rs','pub extern "C" fn vetro_swap_enable(enabled: u32) {','''pub extern "C" fn vetro_carryseed_pacga(enabled: u32) {
    vetro_machine::carryseed::enable(enabled != 0);
}

#[cfg(target_arch = "wasm32")]
#[unsafe(no_mangle)]
pub extern "C" fn vetro_swap_enable(enabled: u32) {''')
replace(Path('app/worker.mjs'),'  if(cpus>1)swaps=exports;', '''  if(cpus>1)swaps=exports;
  exports.vetro_carryseed_pacga(+(mode==='boot'));''')
replace(Path('make-source.sh'),'crates/vetro-machine/src/panel_motion.rs','crates/vetro-machine/src/panel_motion.rs crates/vetro-machine/src/carryseed.rs')
