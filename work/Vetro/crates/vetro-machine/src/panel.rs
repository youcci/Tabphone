//! Optional browser transport for the resolved IOMobileFramebuffer SwapEnd.
//! Carryseed 0.1.5, arm64 static ikernel. See kernel/iokit.cpp::present.
//! Only enabled for a connected display. Keep the guest's layer selection,
//! synchronization, validation, surface lifetime and swap completion intact.
//! The sole substituted call is the final notification to hostlink::changed.
use std::sync::{
    Mutex,
    atomic::{AtomicBool, AtomicU32, Ordering},
};
use vetro_cpu::sys::{AccessReq, SysBus, TranslationRegs};
use vetro_cpu::{Access, Cpu};
use vetro_jit::sys::{PANEL_BEGIN, PANEL_CHANGED, translation_regs};

const CODE_PAGE: u64 = PANEL_BEGIN & !4095;
const PAGE_HASH: u64 = 0x829de646a067fb9a;
const FRONT: u64 = 0x86cd28;
const CHANGED: u64 = 0x476820;
const HEADER: usize = 32;
const MAX_SIZE: usize = 32 * 1024 * 1024;

struct Request {
    capture: crate::backdrop::Capture,
    ttbr: u64,
    sp: u64,
    lr: u64,
    id: u32,
    surface: u32,
}

// One VM per Wasm memory. Calls can migrate between ARM cores.
// No lock is held during a page walk or while invoking JavaScript.
static BEGIN: Mutex<Option<Request>> = Mutex::new(None);
static ENABLED: AtomicBool = AtomicBool::new(false);
static READY: AtomicBool = AtomicBool::new(false);
static MISSED: AtomicU32 = AtomicU32::new(0);
static SEEN: AtomicU32 = AtomicU32::new(0);
struct Queue {
    pending: Vec<u8>,
    reading: Vec<u8>,
    spare: Vec<u8>,
}
static QUEUE: Mutex<Queue> =
    Mutex::new(Queue { pending: Vec::new(), reading: Vec::new(), spare: Vec::new() });

pub fn enable(on: bool) {
    ENABLED.store(on, Ordering::Release);
    if !on {
        crate::backdrop::enable(false);
        crate::panel_motion::reset();
        *BEGIN.lock().unwrap() = None;
        let mut q = QUEUE.lock().unwrap();
        q.pending.clear();
        READY.store(false, Ordering::Release);
    }
}
pub fn counts() -> u64 {
    (u64::from(SEEN.load(Ordering::Relaxed)) << 32) | u64::from(MISSED.load(Ordering::Relaxed))
}
/// Called only by the coordinator. The returned bytes stay immutable until
/// the coordinator takes the next command, even across a memory growth.
/// While the browser is still displaying the preceding direct surface,
/// an identical refresh need not transfer pixels or reset interpolation.
pub fn take(coalesce: bool) -> *const u8 {
    if !READY.load(Ordering::Acquire) {
        return std::ptr::null();
    }
    let mut q = QUEUE.lock().unwrap();
    READY.store(false, Ordering::Release);
    if q.pending.is_empty() {
        return std::ptr::null();
    }
    // Ignore only the command and swap/surface IDs. Compare the entire
    // layout and payload, including row padding. The preceding packet
    // remains immutable and live even when the caller skips this one.
    if coalesce && q.reading.len() == q.pending.len() && q.reading[12..] == q.pending[12..] {
        q.pending.clear();
        return std::ptr::null();
    }
    let packet = std::mem::take(&mut q.pending);
    q.spare = std::mem::replace(&mut q.reading, packet);
    q.reading.as_ptr()
}
pub(crate) fn read(bus: &mut impl SysBus, regs: &TranslationRegs, addr: u64, out: &mut [u8]) -> Option<()> {
    read_mapped(bus, regs, addr, out, |_, _| {})
}

fn read_mapped(
    bus: &mut impl SysBus,
    regs: &TranslationRegs,
    mut addr: u64,
    mut out: &mut [u8],
    mut mapped: impl FnMut(u64, usize),
) -> Option<()> {
    if addr.checked_add(out.len() as u64)? > 1 << 48 {
        return None;
    }
    let total = out.len();
    while !out.is_empty() {
        let n = out.len().min(4096 - (addr as usize & 4095));
        let pa = bus.translate(regs, addr, AccessReq { access: Access::Read, el: 0, aligned: false }).ok()?;
        if !bus.read_phys_ram(pa, &mut out[..n]) {
            return None;
        }
        mapped(pa, total - out.len());
        out = &mut out[n..];
        addr += n as u64;
    }
    Some(())
}
fn known(bus: &mut impl SysBus, regs: &TranslationRegs) -> bool {
    let mut code = [0; 4096];
    read(bus, regs, CODE_PAGE, &mut code).is_some()
        && code.iter().fold(0xcbf29ce484222325u64, |h, b| (h ^ u64::from(*b)).wrapping_mul(0x100000001b3))
            == PAGE_HASH
}
fn submit(bus: &mut impl SysBus, regs: &TranslationRegs, request: &Request) -> Option<()> {
    let mut meta = [0u8; 33];
    read(bus, regs, FRONT, &mut meta)?;
    let word = |i: usize| u32::from_le_bytes(meta[i..i + 4].try_into().unwrap());
    let wide = |i: usize| u64::from_le_bytes(meta[i..i + 8].try_into().unwrap());
    let (surface, base, w, h, pitch, half) = (word(0), wide(8), word(16), word(20), wide(24), meta[32]);
    if surface != request.surface
        || base == 0
        || !(1..=4096).contains(&w)
        || !(1..=4096).contains(&h)
        || half > 1
    {
        return None;
    }
    let bpp = 4 << half;
    let row = w * bpp;
    let stride = u32::try_from(pitch).ok()?;
    if stride < row || stride % bpp != 0 {
        return None;
    }
    // No readable tail padding is required in the last row of an IOSurface.
    let len = usize::try_from(pitch * (h - 1) as u64 + u64::from(row)).ok()?;
    if len > MAX_SIZE {
        return None;
    }
    let collect = request.capture.active() && half == 0 && base & 4095 == 0;
    let mut packet = std::mem::take(&mut QUEUE.lock().unwrap().spare);
    packet.try_reserve_exact((HEADER + len).saturating_sub(packet.len())).ok()?;
    packet.resize(HEADER + len, 0);
    for (out, v) in
        packet.chunks_exact_mut(4).zip([5, request.id, surface, w, h, stride, half as u32, len as u32])
    {
        out.copy_from_slice(&v.to_le_bytes());
    }
    let mut check = [0; 33];
    // Resolve only against the exact page translations used to read
    // this frame. Exclude ambiguous aliases, row padding and other images.
    let mut pages = std::collections::HashMap::new();
    let valid = read_mapped(bus, regs, base, &mut packet[HEADER..], |pa, offset| {
        if collect {
            pages.entry(pa >> 12).and_modify(|v| *v = usize::MAX).or_insert(offset);
        }
    })
    .is_some()
        && read(bus, regs, FRONT, &mut check).is_some()
        && meta == check;
    if valid
        && collect
        && let Some(field) =
            request.capture.resolve(&pages, &packet[HEADER..], w as usize, h as usize, stride as usize)
        && packet.try_reserve_exact(field.len()).is_ok()
    {
        // Bit 8 of the command flags a tightly packed optional 8x8 grid.
        // Leave the original stride and pixel count untouched.
        packet[1] = 1;
        packet.extend_from_slice(&field);
    }
    let mut q = QUEUE.lock().unwrap();
    if !valid || !ENABLED.load(Ordering::Acquire) {
        q.spare = packet;
        return None;
    }
    // Latest complete swap wins if a second arrives before the browser polls.
    std::mem::swap(&mut q.pending, &mut packet);
    if packet.capacity() > 0 {
        q.spare = packet;
    }
    READY.store(true, Ordering::Release);
    Some(())
}
#[cold]
pub(crate) fn instruction(cpu: &mut Cpu, bus: &mut vetro_mmu::MmuBus<impl vetro_jit::SysPhys>, pc: u64) {
    if cpu.sys.el != 0 || cpu.sys.sctlr_el1 & (1 << 24) != 0 || !ENABLED.load(Ordering::Acquire) {
        return;
    }
    if vetro_jit::sys::material_boundary(pc) {
        return crate::material::instruction(cpu, bus, pc);
    }
    use vetro_jit::sys::{CA_ATTACH, CA_DETACH, CA_TRANSFORM, CA_WRITE};
    if matches!(pc, CA_ATTACH | CA_DETACH | CA_TRANSFORM | CA_WRITE) {
        return crate::panel_motion::instruction(cpu, bus, pc);
    }
    if !matches!(pc, PANEL_BEGIN | PANEL_CHANGED) && vetro_jit::sys::display_boundary(pc) {
        return crate::blend::translate(cpu, bus, pc);
    }
    let regs = translation_regs(cpu);
    if pc == PANEL_BEGIN {
        // Just executed SUB SP, SP, #0x1d0. Snapshot before x22 is reused.
        if cpu.pc == pc + 4 && cpu.x[2] as u8 == 0 && cpu.x[1] as u32 != 0 && known(bus, &regs) {
            SEEN.fetch_add(1, Ordering::Relaxed);
            *BEGIN.lock().unwrap() = Some(Request {
                capture: crate::backdrop::take(),
                ttbr: regs.ttbr0,
                sp: cpu.sp.wrapping_add(0x1d0),
                lr: cpu.x[30],
                id: cpu.x[0] as u32,
                surface: cpu.x[1] as u32,
            });
        }
    } else if pc == PANEL_CHANGED && cpu.pc == CHANGED && cpu.x[0] == 0 {
        // A missing entry, unsupported mapping or a concurrent swap always
        // proceeds through the ordinary guest display notification.
        let req = BEGIN.lock().unwrap().take();
        if let Some(req) = req {
            if req.ttbr == regs.ttbr0
                && req.sp == cpu.sp
                && req.lr == cpu.x[30]
                && known(bus, &regs)
                && submit(bus, &regs, &req).is_some()
            {
                cpu.pc = req.lr;
            } else {
                MISSED.fetch_add(1, Ordering::Relaxed);
            }
        }
    }
}
