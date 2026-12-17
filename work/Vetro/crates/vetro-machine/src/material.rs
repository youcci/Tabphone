//! Read-only Carryseed 24B156 software rendering decisions. These sites
//! precede a substitute system color or the disabling of a backdrop. They
//! identify an intent, not the contents of a Metal shader or a CALayer ID.
//! Keep pointers, objects and all guest pixels out of this command channel.
use std::sync::atomic::{AtomicU32, Ordering};
use vetro_jit::sys::*;

#[derive(Clone, Copy, PartialEq, Debug)]
#[repr(u32)]
enum Command {
    Backdrop = 1,
    Glass = 2,
    Selection = 3,
    Platter = 4,
    Overlay = 5,
}

static SENT: AtomicU32 = AtomicU32::new(0);

pub(crate) fn reset() {
    SENT.store(0, Ordering::Release);
}

fn first(mask: &AtomicU32, command: Command) -> bool {
    let bit = 1 << command as u32;
    mask.fetch_or(bit, Ordering::AcqRel) & bit == 0
}

// Four instructions of the CPU path in carryseed/tools/fwprep/cache.go.
// Check the decision itself as well as the first instruction after the
// branch. The observer runs after that one instruction has retired.
fn site(pc: u64) -> Option<(u64, [u32; 4], Command)> {
    use Command::*;
    Some(match pc {
        // isBackdropRequiredEver returned true and renderer is software.
        MATERIAL_REQUIRED => (pc - 12, [0xf0e42ee9, 0xb94bb529, 0x37f80069, 0x52800036], Backdrop),
        // The glass witness has matched. x19 still owns the original argument.
        VIEW_GLASS => (pc - 8, [0xeb0a013f, 0x54000101, 0xf02cfa48, 0xf9444d00], Glass),
        // The tab lens would enable its backdrop and color matrix.
        LENS_BACKDROP => (pc, [0xf02cfa48, 0xf9444d00, 0x946576b8, 0x9466629b], Selection),
        // Both controller paths share this helper before choosing a UIColor.
        MODULE_GLASS => (pc, [0xd503237f, 0xa9bf7be0, 0xd020dd28, 0xf9476d00], Platter),
        OVERLAY_BACKDROP => (pc, [0xd0204448, 0xf9476d00, 0x6f00e400, 0x1e6d9001], Overlay),
        // Reopening an existing overlay skips configureBackdrop.
        OVERLAY_PROGRESS => (pc - 8, [0x36f80049, 0x141eb62f, 0x52800020, 0xd65f03c0], Overlay),
        _ => return None,
    })
}

fn decode(pc: u64, next: u64, words: [u32; 4], x: &[u64]) -> Option<Command> {
    let (_, expected, kind) = site(pc)?;
    if next != pc + 4 || words != expected {
        return None;
    }
    match kind {
        Command::Backdrop if x[0] & 1 == 0 || x[22] != 1 => None,
        Command::Glass if x[9] != 0x1e22ca088 || x[10] != x[9] => None,
        _ => Some(kind),
    }
}

#[cfg(target_arch = "wasm32")]
pub(crate) fn instruction(cpu: &vetro_cpu::Cpu, bus: &mut impl vetro_cpu::sys::SysBus, pc: u64) {
    if !crate::backdrop::enabled() {
        return;
    }
    let Some((addr, _, _)) = site(pc) else {
        return;
    };
    let mut bytes = [0; 16];
    if crate::panel::read(bus, &translation_regs(cpu), addr, &mut bytes).is_none() {
        return;
    }
    let words = std::array::from_fn(|i| u32::from_le_bytes(bytes[4 * i..4 * i + 4].try_into().unwrap()));
    let Some(kind) = decode(pc, cpu.pc, words, &cpu.x) else {
        return;
    };
    if !first(&SENT, kind) {
        return;
    }
    // No locks held. The browser acknowledges after queue.submit, without
    // waiting for GPU readback. The original guest operation always resumes.
    let mut command = (kind as u32).to_le_bytes();
    unsafe {
        crate::blend::blend_over(command.as_mut_ptr(), 1, 10);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_known_software_material_decisions_pass() {
        let mut x = [0; 31];
        x[0] = 1;
        x[22] = 1;
        x[9] = 0x1e22ca088;
        x[10] = x[9];
        for pc in
            [MATERIAL_REQUIRED, VIEW_GLASS, LENS_BACKDROP, MODULE_GLASS, OVERLAY_BACKDROP, OVERLAY_PROGRESS]
        {
            assert!(display_boundary(pc));
            let (_, mut code, kind) = site(pc).unwrap();
            assert_eq!(decode(pc, pc + 4, code, &x), Some(kind));
            assert_eq!(decode(pc, pc, code, &x), None);
            for w in 0..4 {
                code[w] ^= 1;
                assert_eq!(decode(pc, pc + 4, code, &x), None);
                code[w] ^= 1;
            }
        }
        assert!(site(CA_TRANSFORM).is_none());
        x[9] = 0;
        x[0] = 0;
        for pc in [VIEW_GLASS, MATERIAL_REQUIRED] {
            assert_eq!(decode(pc, pc + 4, site(pc).unwrap().1, &x), None);
        }
    }

    #[test]
    fn coalesce_within_each_swap_only() {
        let mask = AtomicU32::new(0);
        for _ in 0..2 {
            assert!(first(&mask, Command::Overlay));
            assert!(first(&mask, Command::Glass));
            assert!(!first(&mask, Command::Overlay));
            mask.store(0, Ordering::Release);
        }
    }
}
