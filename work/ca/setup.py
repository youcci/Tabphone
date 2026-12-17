from pathlib import Path
src=Path('Vetro/crates')
m=src/'vetro-machine/src'
p=src/'vetro-jit/src/sys.rs'
s=Path('ca/prev/sys.rs').read_text()
s=s.replace('pub const CA_TRANSFORM:', '''// Carryseed 24B156 software renderer decisions, before the substitute
// UIView fills or the disabling of a requested backdrop.
pub const MATERIAL_REQUIRED: u64 = 0x1bbd22e3c;
pub const MATERIAL_TINT: u64 = 0x1bbd22e54;
pub const OVERLAY_BACKDROP: u64 = 0x227977594;
pub const OVERLAY_PROGRESS: u64 = 0x2279775d8;
pub const MODULE_GLASS: u64 = 0x22665b7bc;
pub const ALERT_GLASS: u64 = 0x1867a0ee8;
pub const VIEW_GLASS: u64 = 0x1867a0f30;
pub const LENS_BACKDROP: u64 = 0x1867a0f68;

pub fn material_boundary(pc: u64) -> bool {
    matches!(
        pc,
        MATERIAL_REQUIRED | MATERIAL_TINT | OVERLAY_BACKDROP | OVERLAY_PROGRESS
            | MODULE_GLASS | ALERT_GLASS | VIEW_GLASS | LENS_BACKDROP
    )
}

pub const CA_TRANSFORM:''').replace('pub fn display_boundary(pc: u64) -> bool {\n    matches!', 'pub fn display_boundary(pc: u64) -> bool {\n    material_boundary(pc) || matches!')
p.write_text(s)
p=m/'panel.rs'
p.write_text(Path('ca/prev/panel.rs').read_text().replace('    use vetro_jit::sys::{CA_ATTACH', '''    if vetro_jit::sys::material_boundary(pc) {
        return crate::backdrop::instruction(cpu, bus, pc);
    }
    use vetro_jit::sys::{CA_ATTACH'''))
