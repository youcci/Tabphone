//! Optional EL0 acceleration for the Carryseed 0.1.5 software PACGA ABI.
//! The CPU model itself still traps PACGA. Only an opted-in browser VM with
//! a recognized handler can compute the same result without a SIGILL trip.
use std::sync::atomic::{AtomicBool, Ordering};
use vetro_cpu::sys::{AccessReq, SysBus, TranslationRegs};
use vetro_cpu::{Access, Cpu};

static ENABLED: AtomicBool = AtomicBool::new(false);

pub fn enable(enabled: bool) {
    ENABLED.store(enabled, Ordering::Release);
}

#[inline]
pub fn is_pacga(word: u32) -> bool {
    word & 0xffe0_fc00 == 0x9ac0_3000
}

// SipHash-2-4 over exactly two little-endian u64 words, as used in
// Carryseed kernel/isa_compat.cpp. PACGA writes the high half only.
fn generic_code(k0: u64, k1: u64, value: u64, modifier: u64) -> u64 {
    let mut v =
        [k0 ^ 0x736f6d6570736575, k1 ^ 0x646f72616e646f6d, k0 ^ 0x6c7967656e657261, k1 ^ 0x7465646279746573];
    #[inline]
    fn round([a, b, c, d]: &mut [u64; 4]) {
        *a = a.wrapping_add(*b);
        *b = b.rotate_left(13) ^ *a;
        *a = a.rotate_left(32);
        *c = c.wrapping_add(*d);
        *d = d.rotate_left(16) ^ *c;
        *a = a.wrapping_add(*d);
        *d = d.rotate_left(21) ^ *a;
        *c = c.wrapping_add(*b);
        *b = b.rotate_left(17) ^ *c;
        *c = c.rotate_left(32);
    }
    for m in [value, modifier, 16u64 << 56] {
        v[3] ^= m;
        round(&mut v);
        round(&mut v);
        v[0] ^= m;
    }
    v[2] ^= 0xff;
    for _ in 0..4 {
        round(&mut v);
    }
    (v[0] ^ v[1] ^ v[2] ^ v[3]) & 0xffff_ffff_0000_0000
}

// The whole helper, including feature tests, operand decode and the
// SipHash implementation, is on one 4 KiB executable page. Check its
// fingerprint against the local image. No assumption about guest roots.
const HANDLER: u64 = 0x410880;
const STATE: u64 = 0x771710;

fn mapped(bus: &mut impl SysBus, regs: &TranslationRegs, va: u64, access: Access) -> Option<u64> {
    bus.translate(regs, va, AccessReq { access, el: 0, aligned: true }).ok()
}

// Four interleaved streams avoid a long chain of dependent multiplies.
// Rechecking all 368 instructions also catches a remap to the same PA.
fn fingerprint(code: &[u8; 0x5c0]) -> [u64; 4] {
    let mut hash = [0xcbf29ce484222325u64; 4];
    for line in code.chunks_exact(32) {
        for (h, bytes) in hash.iter_mut().zip(line.chunks_exact(8)) {
            *h = (*h ^ u64::from_le_bytes(bytes.try_into().unwrap())).wrapping_mul(0x100000001b3);
        }
    }
    hash
}

fn compute(cpu: &Cpu, bus: &mut impl SysBus, raw: u32) -> Option<u64> {
    let regs = vetro_jit::sys::translation_regs(cpu);
    let pa = mapped(bus, &regs, HANDLER, Access::Fetch)?;
    if mapped(bus, &regs, HANDLER, Access::Read)? != pa {
        return None;
    }
    let mut code = [0; 0x5c0];
    if !bus.read_phys_ram(pa, &mut code) {
        return None;
    }
    if fingerprint(&code) != [0xcbfe467983a83079, 0xd1271cf5d9cf2f01, 0xfd2784d32dfc8f4c, 0xe8b2f3b440215d20]
    {
        return None;
    }
    // Read through the current user translation, including after fork,
    // exec or checkpoint resume. Never export or cache the guest's key.
    let pa = mapped(bus, &regs, STATE, Access::Read)?;
    let mut state = [0; 32];
    if !bus.read_phys_ram(pa, &mut state) || state[2] != 1 {
        return None;
    }
    let word = |i| u64::from_le_bytes(state[i..i + 8].try_into().unwrap());
    Some(generic_code(word(16), word(24), cpu.xr(((raw >> 5) & 31) as u8), cpu.xsp(((raw >> 16) & 31) as u8)))
}

pub fn execute(cpu: &mut Cpu, bus: &mut impl SysBus, raw: u32) -> bool {
    if !is_pacga(raw)
        || cpu.sys.el != 0
        || !(0x1_0000_0000..0x3_0000_0000).contains(&cpu.pc)
        || !ENABLED.load(Ordering::Acquire)
    {
        return false;
    }
    let Some(value) = compute(cpu, bus, raw) else {
        return false;
    };
    cpu.set_x((raw & 31) as u8, value);
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[allow(deprecated)]
    fn agrees_with_siphash24() {
        use std::hash::{Hasher, SipHasher};
        let mut seed = 0x84914f00a9b5317cu64;
        let mut next = || {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
            seed
        };
        for _ in 0..4096 {
            let (lo, hi, x, y) = (next(), next(), next(), next());
            let mut reference = SipHasher::new_with_keys(lo, hi);
            reference.write(&x.to_le_bytes());
            reference.write(&y.to_le_bytes());
            assert_eq!(generic_code(lo, hi, x, y), reference.finish() & 0xffff_ffff_0000_0000);
        }
    }

    #[test]
    fn word_mask_and_handler_changes() {
        assert!(is_pacga(0x9aca3108));
        assert!(is_pacga(0x9adf33ff));
        for bit in 0..32 {
            assert_eq!(is_pacga(0x9aca3108 ^ (1 << bit)), bit < 10 || (16..21).contains(&bit));
        }
        let mut page = [0; 0x5c0];
        let base = fingerprint(&page);
        for i in 0..page.len() {
            page[i] = 1;
            assert_ne!(base, fingerprint(&page));
            page[i] = 0;
        }
    }
}
