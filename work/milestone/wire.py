from pathlib import Path
src=Path('Vetro/crates')
def change(p,a,b):
 path=src/p;s=path.read_text();assert s.count(a)==1,a;path.write_text(s.replace(a,b))
change('vetro-machine/src/panel_motion.rs','use crate::panel::{read, translation_regs};','use crate::panel::read;\nuse vetro_jit::sys::translation_regs;')
change('vetro-jit/src/sys.rs','pub const PANEL_BEGIN:', '''pub const CA_WRITE: u64 = 0x1843af92c;
pub const CA_ATTACH: u64 = 0x1843c3c04;
pub const CA_DETACH: u64 = 0x1843fad78;
pub const PANEL_BEGIN:''')
change('vetro-jit/src/sys.rs','        PANEL_BEGIN\n','        CA_WRITE | CA_ATTACH | CA_DETACH | PANEL_BEGIN\n')
change('vetro-machine/src/lib.rs','pub mod panel;','pub mod panel;\n#[cfg(target_arch = "wasm32")]\npub mod panel_motion;')
change('vetro-machine/src/panel.rs','    if !on {','    if !on {\n        crate::panel_motion::reset();')
change('vetro-machine/src/panel.rs','    if !matches!(pc, PANEL_BEGIN','''    use vetro_jit::sys::{CA_ATTACH, CA_DETACH, CA_WRITE};
    if matches!(pc, CA_ATTACH | CA_DETACH | CA_WRITE) {
        return crate::panel_motion::instruction(cpu, bus, pc);
    }
    if !matches!(pc, PANEL_BEGIN''')
change('vetro-wasm/src/lib.rs','pub extern "C" fn vetro_swap_counts()', '''pub extern "C" fn vetro_motion_take() -> u64 {
    vetro_machine::panel_motion::take()
}

#[cfg(target_arch = "wasm32")]
#[unsafe(no_mangle)]
pub extern "C" fn vetro_swap_counts()''')
p=Path('make-source.sh');p.write_text(p.read_text().replace('src/panel.rs crates','src/panel.rs crates/vetro-machine/src/panel_motion.rs crates'))
