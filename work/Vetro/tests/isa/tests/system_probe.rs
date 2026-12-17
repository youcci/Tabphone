//! Bare-metal system-mode probe against QEMU.
//!
//! `system/probe.bin` (from `system/probe.S`) reads ID registers, write
//! masks, exception syndromes at EL1 and from EL0, AT and MMU faults, and
//! prints everything on the PL011. `system/probe.expected` is the output recorded
//! from `qemu-system-aarch64 -M virt,gic-version=3 -cpu cortex-a53` (version
//! in `system/probe.qemu`, regenerable with `system/build.sh`). Here the
//! same image runs on Vetro (CPU in system mode + `vetro-mmu`) and
//! the output must match line by line: with the interpreter and with the system-mode
//! JIT (`vetro_jit::SysJit` on wasmtime, threshold 0: every block
//! is translated immediately), which must also give the same instructions.

use std::collections::BTreeMap;

use vetro_cpu::sysreg::EnvReg;
use vetro_cpu::{Cpu, CpuEnv, SysConfig, SysEvent};
use vetro_jit::{Next, SysJit, SysJitConfig, SysPhys};
use vetro_jit_native::NativeEngine;
use vetro_mmu::{BusError, Mmu, MmuBus, PhysMemory};

const PROBE: &[u8] = include_bytes!("../system/probe.bin");
const EXPECTED: &str = include_str!("../system/probe.expected");

const LOAD: u64 = 0x4008_0000;
const RAM_BASE: u64 = 0x4000_0000;
const RAM_SIZE: u64 = 128 << 20;
const UART: u64 = 0x0900_0000;

/// RAM of `-m 128M` plus only the PL011 data register (the other
/// peripherals are not needed by the probe). The rest gives a decode error.
#[derive(Default)]
struct Board {
    pages: BTreeMap<u64, Box<[u8; 4096]>>,
    out: Vec<u8>,
    /// Pages with code translated by the JIT, and those written since then.
    watched: std::collections::BTreeSet<u64>,
    dirty: Vec<u64>,
}

impl Board {
    fn ram(p: u64) -> bool {
        (RAM_BASE..RAM_BASE + RAM_SIZE).contains(&p)
    }
}

impl PhysMemory for Board {
    fn read(&mut self, pa: u64, buf: &mut [u8]) -> Result<(), BusError> {
        if (UART..UART + 0x1000).contains(&pa) {
            buf.fill(0); // FR = 0: FIFO never full
            return Ok(());
        }
        for (k, b) in buf.iter_mut().enumerate() {
            let p = pa + k as u64;
            if !Self::ram(p) {
                return Err(BusError::Decode);
            }
            *b = self.pages.get(&(p >> 12)).map_or(0, |pg| pg[(p & 0xfff) as usize]);
        }
        Ok(())
    }

    fn write(&mut self, pa: u64, data: &[u8]) -> Result<(), BusError> {
        if pa == UART {
            self.out.push(data[0]);
            return Ok(());
        }
        if (UART..UART + 0x1000).contains(&pa) {
            return Ok(());
        }
        for (k, &b) in data.iter().enumerate() {
            let p = pa + k as u64;
            if !Self::ram(p) {
                return Err(BusError::Decode);
            }
            self.pages.entry(p >> 12).or_insert_with(|| Box::new([0; 4096]))[(p & 0xfff) as usize] = b;
            if self.watched.remove(&(p >> 12)) {
                self.dirty.push(p >> 12);
            }
        }
        Ok(())
    }
}

/// The same memory as seen by the JIT: RAM only (the PL011 goes
/// to the interpreter), without a software TLB (the RAM is not contiguous).
impl SysPhys for Board {
    fn ram_read(&mut self, pa: u64, buf: &mut [u8]) -> bool {
        (Self::ram(pa) && Self::ram(pa + buf.len() as u64 - 1)) && self.read(pa, buf).is_ok()
    }
    fn ram_write(&mut self, pa: u64, data: &[u8]) -> Option<bool> {
        if !(Self::ram(pa) && Self::ram(pa + data.len() as u64 - 1)) {
            return None;
        }
        let before = self.dirty.len();
        self.write(pa, data).ok()?;
        Some(self.dirty.len() > before)
    }
    fn watch_code(&mut self, page: u64) -> bool {
        Self::ram(page << 12) && self.watched.insert(page) | true
    }
    fn is_watched(&self, page: u64) -> bool {
        self.watched.contains(&page)
    }
    fn take_code_dirty(&mut self, out: &mut Vec<u64>) {
        out.append(&mut self.dirty);
    }
}

struct NoEnv;

impl CpuEnv for NoEnv {
    fn irq_line(&mut self) -> bool {
        false
    }
    fn read_sysreg(&mut self, _: EnvReg) -> u64 {
        0
    }
    fn write_sysreg(&mut self, _: EnvReg, _: u64) {}
}

const PSCI_SYSTEM_OFF: u64 = 0x8400_0008;
const PSCI_NOT_SUPPORTED: u64 = -1i64 as u64;

/// Runs the probe (with the JIT if `jit`); returns the PL011 output and
/// the instructions executed up to SYSTEM_OFF.
fn run_probe(jit: bool) -> (String, u64) {
    let mut board = Board::default();
    board.write(LOAD, PROBE).unwrap();
    let mut mmu = Mmu::new(Mmu::PA_BITS_CORTEX_A53);
    let mut cpu = Cpu::new();
    cpu.reset_system(SysConfig::default());
    cpu.pc = LOAD;
    let mut sj = jit
        .then(|| SysJit::new(NativeEngine::new(), SysJitConfig { hot_threshold: 0, ..Default::default() }));
    let mut next = Next::Jit;
    let mut done = false;
    let mut steps = 0u64;
    const LIMIT: u64 = 2_000_000;
    while steps < LIMIT {
        // Like `Machine::run`: translated blocks between one step and the next
        // (no interrupts here).
        if let Some(j) = sj.as_mut()
            && next == Next::Jit
            && !cpu.sys.il
            && cpu.pc & 3 == 0
        {
            let r = j.run(&mut cpu, &mut mmu, &mut board, LIMIT - steps);
            steps += r.steps;
            next = if r.next == Next::Jit && r.steps == 0 { Next::One } else { r.next };
            if r.steps > 0 {
                continue;
            }
        }
        let old = cpu.pc;
        let ev = cpu.step_system(&mut MmuBus::new(&mut mmu, &mut board), &mut NoEnv);
        steps += 1;
        next = match next {
            Next::Cold if ev == SysEvent::Executed && cpu.pc == old + 4 && cpu.pc >> 12 == old >> 12 => {
                Next::Cold
            }
            _ => Next::Jit,
        };
        match ev {
            SysEvent::Executed
            | SysEvent::Exception { .. }
            | SysEvent::WaitForInterrupt
            | SysEvent::Yield => {}
            SysEvent::Hvc(_) if cpu.x[0] == PSCI_SYSTEM_OFF => {
                done = true;
                break;
            }
            // Like QEMU's PSCI for an unknown function.
            SysEvent::Hvc(_) => cpu.x[0] = PSCI_NOT_SUPPORTED,
            other => panic!("unexpected event {other:?} at PC {:#x}", cpu.pc),
        }
    }
    let got = String::from_utf8_lossy(&board.out).into_owned();
    assert!(done, "the probe did not reach SYSTEM_OFF (JIT: {jit}); output so far:\n{got}");
    if let Some(j) = &sj {
        let s = j.stats();
        assert!(s.jit_steps > steps / 4, "the JIT must have executed part of the probe: {s:?}");
    }
    (got, steps)
}

#[test]
fn sonda_di_sistema_uguale_a_qemu() {
    let (got, steps) = run_probe(false);
    check(&got);
    let (jit, jit_steps) = run_probe(true);
    assert_eq!(jit_steps, steps, "instructions differ with the JIT");
    check(&jit);
}

fn check(got: &str) {
    let ours: Vec<&str> = got.lines().collect();
    for (i, (g, w)) in ours.iter().zip(EXPECTED.lines()).enumerate() {
        let ctx = ours[i.saturating_sub(3)..(i + 6).min(ours.len())].join("\n");
        // The reference Cortex-A53 has no LSE. Tabphone implements and
        // advertises FEAT_LSE. Compare the exact expected feature word
        // on both execution paths without changing the QEMU fixture.
        let w = match w {
            "ID_AA64ISAR0=0000000000011120" => "ID_AA64ISAR0=0000000000211120",
            other => other,
        };
        assert_eq!(*g, w, "line {}: Vetro and QEMU diverge; Vetro:\n{ctx}", i + 1);
    }
    assert_eq!(got.lines().count(), EXPECTED.lines().count(), "different number of lines");
}

#[test]
fn exception_registers_match_the_interpreter() {
    let program: [u32; 6] = [
        0xd518_c01e, // msr vbar_el1, x30
        0xd518_601d, // msr far_el1, x29
        0xd518_521c, // msr esr_el1, x28
        0xd538_c003, // mrs x3, vbar_el1
        0xd538_6004, // mrs x4, far_el1
        0xd538_5205, // mrs x5, esr_el1
    ];
    let mut board = Board::default();
    for (i, w) in program.iter().enumerate() {
        board.write(LOAD + i as u64 * 4, &w.to_le_bytes()).unwrap();
    }
    let mut cpu = Cpu::new();
    cpu.reset_system(SysConfig::default());
    cpu.pc = LOAD;
    cpu.x[30] = 0xfffc_1234_5678_7fff;
    cpu.x[29] = 0x1234_5678_9012_3456;
    cpu.x[28] = 0xfedc_ba98_7654_3210;
    let mut want = cpu.clone();
    let mut mmu = Mmu::new(Mmu::PA_BITS_CORTEX_A53);
    for _ in program {
        let ev = want.step_system(&mut MmuBus::new(&mut mmu, &mut board), &mut NoEnv);
        assert_eq!(ev, SysEvent::Executed);
    }
    let mut jit =
        SysJit::new(NativeEngine::new(), SysJitConfig { hot_threshold: 0, batch: 1, ..Default::default() });
    let r = jit.run(&mut cpu, &mut mmu, &mut board, program.len() as u64);
    assert_eq!(r.steps, program.len() as u64);
    assert_eq!(cpu, want);
    assert_eq!(cpu.x[3], 0xfffc_1234_5678_7fe0);
}

#[test]
fn forward_edges_and_loop_back_edges_keep_the_exact_budget() {
    // Both arms of a diamond merge at x3. The final branch goes
    // through another block back to the first instruction.
    let program: [u32; 9] = [
        0x91000421, // add x1,x1,#1
        0x36000061, // tbz x1,#0,even
        0x91000842, // add x2,x2,#2
        0x14000002, // b tail
        0x91000c42, // even: add x2,x2,#3
        0x8b020063, // tail: add x3,x3,x2
        0xb5000041, // cbnz x1,.+8
        0x14000000, // b .
        0x17fffff8, // b start
    ];
    let mut board = Board::default();
    for (i, w) in program.iter().enumerate() {
        board.write(LOAD + i as u64 * 4, &w.to_le_bytes()).unwrap();
    }
    let mut cpu = Cpu::new();
    cpu.reset_system(SysConfig::default());
    cpu.pc = LOAD;
    let mut want = cpu.clone();
    let mut mmu = Mmu::new(Mmu::PA_BITS_CORTEX_A53);
    let mut reference = Mmu::new(Mmu::PA_BITS_CORTEX_A53);
    let mut jit =
        SysJit::new(NativeEngine::new(), SysJitConfig { hot_threshold: 0, batch: 1, ..Default::default() });
    let mut total = 0;
    for limit in [1, 3, 7, 5, 16, 101, 103, 10_003] {
        let run = jit.run(&mut cpu, &mut mmu, &mut board, limit);
        assert!(run.steps <= limit);
        total += run.steps;
        for _ in 0..run.steps {
            assert_eq!(
                want.step_system(&mut MmuBus::new(&mut reference, &mut board), &mut NoEnv),
                SysEvent::Executed
            );
        }
        assert_eq!(cpu, want);
    }
    assert!(total > 10_000);
}

#[test]
fn register_and_flag_spills_preserve_unexecuted_writes() {
    // At the merge, flags can be incoming, lazy from SUBS, or read
    // and materialized by ADC. A fault before SUBS must preserve both.
    let programs: &[&[u32]] = &[
        &[0x9100_1c03, 0xf100_0864, 0x9a1f_0085, 0xd65f_03c0], // add, subs, adc, ret
        &[0xb400_0040, 0xf100_0864, 0x9100_04a5, 0xd65f_03c0], // cbz skips subs
        &[0xf940_00c7, 0xf100_0864, 0x9100_04a5, 0xd65f_03c0], // ldr before subs
        &[0xf100_0864, 0xf940_00c7, 0x9100_04a5, 0xd65f_03c0], // ldr after subs
        &[0xf100_0864, 0x5400_0040, 0x9100_04a5, 0xd65f_03c0], // b.eq with lazy flags
        &[0x9100_0421, 0x9100_0422, 0xf100_0844, 0xd65f_03c0], // read before write
    ];
    let mut board = Board::default();
    let mut jit =
        SysJit::new(NativeEngine::new(), SysJitConfig { hot_threshold: 0, batch: 1, ..Default::default() });
    let mut mmu = Mmu::new(Mmu::PA_BITS_CORTEX_A53);
    let mut reference = Mmu::new(Mmu::PA_BITS_CORTEX_A53);
    let mut total = 0;
    for (i, words) in programs.iter().enumerate() {
        let start = LOAD + 4096 * i as u64;
        for (j, w) in words.iter().enumerate() {
            board.write(start + 4 * j as u64, &w.to_le_bytes()).unwrap();
        }
        for seed in 0..16 {
            let mut cpu = Cpu::new();
            cpu.reset_system(SysConfig::default());
            cpu.pc = start;
            cpu.nzcv = seed << 28;
            cpu.x.fill(0x4545_4545_4545_4545);
            cpu.x[0] = (seed & 1) as u64;
            cpu.x[3] = (seed & 3) as u64;
            cpu.x[6] = if seed < 8 { RAM_BASE } else { 0 };
            cpu.x[30] = LOAD + 0x10000;
            let mut want = cpu.clone();
            let run = jit.run(&mut cpu, &mut mmu, &mut board, words.len() as u64);
            for _ in 0..run.steps {
                assert_eq!(
                    want.step_system(&mut MmuBus::new(&mut reference, &mut board), &mut NoEnv),
                    SysEvent::Executed
                );
            }
            assert_eq!(cpu, want, "program {i}, flags {seed}");
            total += run.steps;
        }
    }
    assert!(total >= 300, "insufficient translated paths: {total}");
}
