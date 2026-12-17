//! Read-only QuartzCore presentation modifier bridge for build 24B156.
//! The observer never completes a call or alters CPU state. Only the Wasm
//! coordinator can drain it. Guest identifiers stay in the emulator worker.
use crate::panel::read;
use std::sync::{
    Mutex,
    atomic::{AtomicBool, Ordering},
};
use vetro_cpu::{
    Cpu,
    sys::{SysBus, TranslationRegs},
};
use vetro_jit::sys::translation_regs;
use vetro_jit::sys::{CA_ATTACH, CA_DETACH, CA_TRANSFORM, CA_WRITE};

// [kind, address space, modifier or scale, layer/key, x, y, w, h]. The first value
// may precede the attachment. Never discard arbitrary records on overflow.
type Event = [f64; 8];
const CAPACITY: usize = 512;
static READY: AtomicBool = AtomicBool::new(false);
static QUEUE: Mutex<(Vec<Event>, Vec<Event>)> = Mutex::new((Vec::new(), Vec::new()));

pub(crate) fn reset() {
    QUEUE.lock().unwrap().0.clear();
    READY.store(false, Ordering::Release);
}
pub fn take() -> u64 {
    if !READY.swap(false, Ordering::AcqRel) {
        return 0;
    }
    let mut both = QUEUE.lock().unwrap();
    let (pending, reading) = &mut *both;
    std::mem::swap(pending, reading);
    pending.clear();
    if reading.is_empty() {
        return 0;
    }
    (reading.as_ptr() as u64) << 32 | reading.len() as u64
}
fn block<const N: usize>(bus: &mut impl SysBus, regs: &TranslationRegs, address: u64) -> Option<[u8; N]> {
    if !(4096..1 << 48).contains(&address) || address & 7 != 0 {
        return None;
    }
    let mut data = [0; N];
    read(bus, regs, address, &mut data)?;
    Some(data)
}
fn word(bytes: &[u8], at: usize) -> u64 {
    u64::from_le_bytes(bytes[at..at + 8].try_into().unwrap())
}
fn number(bytes: &[u8], at: usize) -> f64 {
    f64::from_bits(word(bytes, at))
}

fn uniform_scale(matrix: &[u8; 128]) -> Option<f64> {
    let scale = number(matrix, 0);
    for i in 0..16 {
        let expected = match i {
            0 | 5 => scale,
            10 | 15 => 1.0,
            _ => 0.0,
        };
        if number(matrix, 8 * i) != expected {
            return None;
        }
    }
    scale.is_finite().then_some(scale)
}
fn observe(cpu: &Cpu, bus: &mut impl SysBus, pc: u64) -> Option<Event> {
    // Check the precise instruction window before relying on register
    // assignments or reading any object. The entry instruction has run.
    if cpu.pc != pc + 4 {
        return None;
    }
    let signature = match pc {
        CA_ATTACH => 0xa3edbf74af137e81,
        CA_DETACH => 0x4f844ac53eb06652,
        CA_TRANSFORM => 0x0e7adb9cb8a47de7,
        CA_WRITE => 0xf73954f034389213,
        _ => return None,
    };
    let regs = translation_regs(cpu);
    let mut code = [0; 64];
    read(bus, &regs, pc, &mut code)?;
    let hash = code.chunks_exact(4).fold(0xcbf29ce484222325u64, |h, w| {
        (h ^ u32::from_le_bytes(w.try_into().unwrap()) as u64).wrapping_mul(0x100000001b3)
    });
    if hash != signature {
        return None;
    }
    let mut e = [0.0; 8];
    e[1] = (regs.ttbr0 & 0x0000_ffff_ffff_f000) as f64;
    let modifier = if pc == CA_WRITE { cpu.x[19] } else { cpu.x[2] };
    if !(4096..1 << 48).contains(&modifier) {
        return None;
    }
    e[2] = modifier as f64;
    if pc != CA_WRITE {
        let layer = cpu.x[0];
        if !(4096..1 << 48).contains(&layer) {
            return None;
        }
        e[3] = layer as f64;
        if pc == CA_DETACH {
            e[0] = 2.0;
            return Some(e);
        }
        let obj = block::<24>(bus, &regs, layer)?;
        let params = block::<136>(bus, &regs, word(&obj, 16))?;
        if pc == CA_TRANSFORM {
            // CALayer.setTransform receives a pointer to a by-value
            // matrix. Only pair uniform scales with current model bounds.
            let matrix = block::<128>(bus, &regs, modifier)?;
            let scale = uniform_scale(&matrix)?;
            if !(0.05..1.0).contains(&scale) {
                return None;
            }
            e[0] = 4.0;
            e[2] = scale;
        } else {
            e[0] = 1.0;
        }
        e[4..].copy_from_slice(&[
            number(&params, 88),
            number(&params, 96),
            number(&params, 120),
            number(&params, 128),
        ]);
    } else {
        // At the validated write site x21 points to doubles, x22 counts
        // components and w24 holds the flags loaded from the modifier.
        if cpu.x[24] & 1 == 0 {
            return None;
        }
        let count = cpu.x[22];
        let obj = block::<64>(bus, &regs, modifier)?;
        if word(&obj, 48) != count {
            return None;
        }
        let desc = block::<40>(bus, &regs, word(&obj, 8))?;
        let path = word(&desc, 32);
        if desc[13] & 1 != 0 || path >> 32 != 0 || path & 1 == 0 {
            return None;
        }
        let key = path >> 1;
        e[0] = 3.0;
        e[3] = key as f64;
        match (key, count) {
            // The numeric value is followed by equally many velocity
            // components. The caller zeros missing velocities. Use the
            // spare event fields for scalar and position tangents.
            (166 | 573, 1) => {
                // CALayer.cornerRadius (in points) and opacity.
                let scalar = block::<16>(bus, &regs, cpu.x[21])?;
                e[4] = number(&scalar, 0);
                e[5] = number(&scalar, 8);
            }
            (604, 2) | (84, 4) => {
                let rect = block::<32>(bus, &regs, cpu.x[21])?;
                for j in 0..4 {
                    e[4 + j] = number(&rect, 8 * j);
                }
            }
            (753, 16) => {
                let matrix = block::<128>(bus, &regs, cpu.x[21])?;
                let scale = uniform_scale(&matrix)?;
                e[4] = scale;
                e[5] = number(&block::<8>(bus, &regs, cpu.x[21].checked_add(128)?)?, 0);
            }
            _ => return None,
        }
    }
    e[4..].iter().all(|v| v.is_finite() && v.abs() <= 16384.0).then_some(e)
}
pub(crate) fn instruction(cpu: &Cpu, bus: &mut impl SysBus, pc: u64) {
    if let Some(event) = observe(cpu, bus, pc) {
        let mut both = QUEUE.lock().unwrap();
        if both.0.len() == CAPACITY {
            both.0.clear();
            both.0.push([0.0; 8]);
        }
        both.0.push(event);
        READY.store(true, Ordering::Release);
    }
}
