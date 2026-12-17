//! `SysJit`: the system-mode JIT (ADR 0012, ADR 0013).
//!
//! # Contract
//! [`SysJit::run`] executes only translated blocks, at most `budget` steps,
//! and stops before anything the interpreter has to do: untranslated
//! instructions, faults (including accesses outside RAM, i.e. MMIO),
//! SVC. Every block executed gives the same result that its steps would
//! have given with `Cpu::step_system`, provided that:
//! - the caller does not ask it to run when the interpreter would take
//!   an interrupt (unmasked IRQ, FIQ or SError), with PSTATE.IL or with
//!   a misaligned PC;
//! - `budget` does not exceed the steps until the next platform event
//!   (timer deadline): inside the blocks nothing changes the interrupt
//!   lines, because no block touches MMIO or the system registers.
//!
//! So the clock (the number of instructions) and the points where
//! interrupts arrive are identical to the interpreter.
//!
//! # Regions (ADR 0024)
//! - A region is looked up by (`pc`, EL, TBI0, TBI1, SPSel, FP) and is valid for
//!   the physical address it was read from: on every entry from the host
//!   `pc` is translated again with the MMU (as a fetch, with the permissions of EL: the
//!   same translation as the interpreter, including the cache of recent
//!   translations) and the region of that physical page is used. Cold code
//!   (below the threshold) is not even translated.
//! - Every base block of a compiled region is also one of its entries: a
//!   `pc` already inside a region does not cause another one to be translated.
//! - MSR DAIF/DAIFClr that unmask interrupts exit with `YIELD`:
//!   `run` returns to the caller, which checks interrupts again.
//! - Every physical page with blocks is watched ([`SysPhys::watch_code`]):
//!   any write (CPU, device DMA, loading) marks it
//!   dirty, and its blocks are discarded before the next run. A
//!   store by a block to a watched page makes it exit right after
//!   (`STOP`).
//!
//! # Chaining
//! The blocks live in a function table shared among the modules; the
//! dispatcher (a generated module, [`translate::dispatcher`]) goes from one
//! block to the next without returning to the host, as long as the jump cache
//! ([`area::JC`]) has an entry for the new `pc` with the current context. The
//! entries are written only by the host, after checking the translation of the
//! fetch; the context (`ctx`) is an epoch that changes with the translation
//! registers, with every TLBI and with every block invalidation, plus the
//! region parameters (EL, TBI, SPSel, FP).
//!
//! # Software TLB
//! The blocks read and write RAM directly when the page is
//! in the software TLB ([`area::tlb`]) of their EL and the access is aligned,
//! or in the TLB of unaligned ones ([`area::tlb_u`], filled only after a
//! successful unaligned access: Normal memory and SCTLR_EL1.A at 0) and
//! the access stays within the page; otherwise they call `ld`/`st`. The host
//! fills the TLB only after a
//! successful access (same permissions, same page), only for RAM pages
//! that the engine can reach ([`Engine::host_address`]) and, for
//! writes, only for pages without blocks. It flushes it with the translation
//! registers and with TLBIs, like the MMU's TLB.
//!
//! The MMU's TLB sees fewer accesses than with the interpreter (no fetches
//! inside the blocks, no accesses from the fast path): the result
//! changes only for a guest that modifies the page tables without
//! TLBI, which the architecture leaves unpredictable and Linux does not do.

use std::cell::Cell;
use std::collections::HashMap;
use std::hash::{BuildHasherDefault, Hasher};
use std::rc::Rc;

use vetro_cpu::sys::{AccessReq, SysBus, TranslationRegs, cntkctl, cpacr, sctlr};
use vetro_cpu::{Access, Cpu};
use vetro_mmu::{BusError, Inval, Mmu, MmuBus, MmuRegs, PhysMemory, tcr};

use crate::engine::{Engine, Host, TABLE_SIZE};
use crate::profile::Profile;
use crate::share::CodeShare;
use crate::state::{self, JitState, area, off};
use crate::translate::{self, Chaining, MAX_REGION, Region, SysTarget, ZVA_BYTES};
use crate::wasm::MemoryImport;
use crate::{FAULT, NEXT, STOP, SVC, YIELD};

/// Physical memory as seen by the system-mode JIT.
pub trait SysPhys: PhysMemory {
    /// After unmasking interrupts, may we continue the current JIT run
    /// without resynchronizing devices? Default to the full machine check.
    fn interrupts_quiet(&self, _clock_div: u64, _budget: u64) -> bool {
        false
    }
    /// Read from RAM only, with no side effects: false if `[pa, pa+len)` is not
    /// all RAM.
    fn ram_read(&mut self, pa: u64, buf: &mut [u8]) -> bool;
    /// Validate and fault in a page-local RAM span without consuming
    /// its contents. Engines without a cheaper probe use the RAM read.
    fn ram_prepare(&mut self, pa: u64, len: usize) -> bool {
        len <= 4096 && self.ram_read(pa, &mut [0; 4096][..len])
    }
    /// Write to RAM only: `None` if it is not RAM, otherwise
    /// `Some(true)` if it touched a watched page (now dirty).
    fn ram_write(&mut self, pa: u64, data: &[u8]) -> Option<bool>;
    /// Watches physical page `page` (`pa >> 12`): false if it is not RAM.
    fn watch_code(&mut self, page: u64) -> bool;
    /// True if the page is watched.
    fn is_watched(&self, page: u64) -> bool;
    /// True if writes to the page must go through [`ram_write`](Self::ram_write)
    /// for another reason (a deferred snapshot still has to copy it, ADR
    /// 0046): no software TLB entry for writing it.
    fn write_trapped(&self, _page: u64) -> bool {
        false
    }
    /// Appends to `out` the watched pages written since the last call
    /// (which are no longer watched).
    fn take_code_dirty(&mut self, out: &mut Vec<u64>);
    /// After [`watch_code`](Self::watch_code) of a page: true if its code can
    /// be translated now. With cores running in parallel (ADR 0042) the others
    /// must first stop writing to the page directly; until then the JIT leaves
    /// it to the interpreter and reads it again later.
    fn watch_ready(&mut self, _page: u64) -> bool {
        true
    }
    /// RAM as a contiguous host block: physical start address,
    /// pointer and length. Used by the blocks' software TLB.
    fn ram_region(&mut self) -> Option<(u64, *mut u8, usize)> {
        None
    }
}

/// Physical memory reduced to RAM (for the host's walks and accesses):
/// everything else is a decode error, which for the JIT means "the
/// interpreter does it".
struct RamOnly<'a>(&'a mut dyn SysPhys);

impl PhysMemory for RamOnly<'_> {
    fn read(&mut self, pa: u64, buf: &mut [u8]) -> Result<(), BusError> {
        if self.0.ram_read(pa, buf) { Ok(()) } else { Err(BusError::Decode) }
    }
    fn write(&mut self, pa: u64, data: &[u8]) -> Result<(), BusError> {
        self.0.ram_write(pa, data).map(|_| ()).ok_or(BusError::Decode)
    }
}

// Interpreter boundaries used by the optional browser display bridge.
pub const VIMAGE_EXPAND: u64 = 0x247a7e3b8;
pub const VIMAGE_OVER: u64 = 0x247c1a6d8;
pub const QC_MODULATE: u64 = 0x1845b32f4;
pub const QC_MIX: u64 = 0x1845b3424;
pub const QC_LUMA: u64 = 0x1845b2c0c;
pub const QC_MERGE: u64 = 0x1845b2e60;
pub const QC_DISTANCE: u64 = 0x184598ef4;
pub const QC_HALF_ROW: u64 = 0x1845a32c4;
pub const QC_TINT: u64 = 0x1845b3760;
pub const QC_RGB_ROW: u64 = 0x18459b73c;
pub const QC_RGB_AFFINE: u64 = 0x18459b7f0;
pub const QC_MASK_ROW: u64 = 0x1845a0620;
pub const QC_MASK_AFFINE: u64 = 0x1845a06f8;
pub const QC_RGB_EDGE: u64 = 0x18459b8a8;
pub const QC_MASK_EDGE: u64 = 0x1845a07d4;
pub const RB_MATRIX: u64 = 0x1b377f2f0;
pub const VIMAGE_PACK: u64 = 0x247a7e48c;
// Carryseed 24B156 software renderer decisions, before the substitute
// UIView fills or the disabling of a requested backdrop.
pub const MATERIAL_REQUIRED: u64 = 0x1bbd22e3c;
pub const OVERLAY_BACKDROP: u64 = 0x227977594;
pub const OVERLAY_PROGRESS: u64 = 0x2279775d8;
pub const MODULE_GLASS: u64 = 0x22665b7bc;
pub const VIEW_GLASS: u64 = 0x1867a0f30;
pub const LENS_BACKDROP: u64 = 0x1867a0f68;

pub fn material_boundary(pc: u64) -> bool {
    matches!(
        pc,
        MATERIAL_REQUIRED | OVERLAY_BACKDROP | OVERLAY_PROGRESS | MODULE_GLASS | VIEW_GLASS | LENS_BACKDROP
    )
}

pub const CA_TRANSFORM: u64 = 0x1842e3a94;
pub const CA_WRITE: u64 = 0x1843af92c;
pub const CA_ATTACH: u64 = 0x1843c3c04;
pub const CA_DETACH: u64 = 0x1843fad78;
pub const PANEL_BEGIN: u64 = 0x45f824;
pub const PANEL_CHANGED: u64 = 0x45f9e4;

/// Entry points that must pass through the display bridge, even on a
/// cold straight-line run. All other code stays on its usual JIT path.
pub fn display_boundary(pc: u64) -> bool {
    material_boundary(pc)
        || matches!(
            pc,
            CA_TRANSFORM
                | CA_WRITE
                | CA_ATTACH
                | CA_DETACH
                | PANEL_BEGIN
                | PANEL_CHANGED
                | VIMAGE_OVER
                | VIMAGE_EXPAND
                | RB_MATRIX
                | VIMAGE_PACK
                | QC_MODULATE
                | QC_MIX
                | QC_LUMA
                | QC_MERGE
                | QC_DISTANCE
                | QC_HALF_ROW
                | QC_TINT
                | QC_RGB_ROW
                | QC_RGB_EDGE
                | QC_RGB_AFFINE
                | QC_MASK_ROW
                | QC_MASK_EDGE
                | QC_MASK_AFFINE
        )
}

/// CPU translation registers (like `Cpu::translation_regs`).
pub fn translation_regs(cpu: &Cpu) -> TranslationRegs {
    let s = &cpu.sys;
    TranslationRegs {
        sctlr: s.sctlr_el1,
        tcr: s.tcr_el1,
        ttbr0: s.ttbr0_el1,
        ttbr1: s.ttbr1_el1,
        mair: s.mair_el1,
    }
}

#[derive(Clone, Copy, Debug)]
pub struct SysJitConfig {
    /// Entries (with the interpreter) at the start of a block before
    /// translating it.
    pub hot_threshold: u32,
    /// Blocks to collect before compiling them into a single module: until
    /// then the hot blocks stay with the interpreter. 1 = immediately. The
    /// module is compiled earlier if the waiting blocks are requested
    /// `batch` times in total (a hot loop does not wait for the others).
    pub batch: usize,
    /// How the modules import the memory.
    pub memory: MemoryImport,
    /// Address of `JitState` (and of the area that follows it, [`area::SIZE`]
    /// bytes) in the engine's memory, aligned to 16.
    pub state_addr: u32,
    /// Counts the interpreter's instructions per class
    /// ([`SysJit::profile_step`], [`Profile`]).
    pub profile: bool,
    /// Names every region function `r<el>_<pc>` in the modules' `name`
    /// section, so that a V8 CPU profile attributes time to guest code (ADR
    /// 0041). Measurement only: the code is the same.
    pub names: bool,
}

impl Default for SysJitConfig {
    fn default() -> Self {
        SysJitConfig {
            hot_threshold: 64,
            batch: 16,
            memory: MemoryImport { min: 1, shared_max: None },
            state_addr: 16,
            profile: false,
            names: false,
        }
    }
}

/// Counters, for measurements.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SysJitStats {
    /// Steps executed by the blocks.
    pub jit_steps: u64,
    /// Dispatcher runs (entries from the host).
    pub runs: u64,
    /// Jump cache entries requested by the dispatcher from the host.
    pub resolves: u64,
    /// Calls to [`SysJit::run`].
    pub calls: u64,
    /// Blocks and modules compiled.
    pub blocks: u64,
    pub modules: u64,
    /// Blocks reused (same instructions at the same address) without
    /// recompiling.
    pub reused: u64,
    /// Pages with blocks invalidated.
    pub invalidated_pages: u64,
    /// Exits due to faults (including MMIO accesses) and to SVC.
    pub faults: u64,
    pub svcs: u64,
    /// Exits due to stores to code.
    pub stops: u64,
    /// Exits after unmasking interrupts (`YIELD`).
    pub yields: u64,
    /// New chaining epochs and software TLB flushes.
    pub epochs: u64,
    pub tlb_flushes: u64,
    /// Entries written into the software TLB.
    pub tlb_fills: u64,
    /// Engine resets.
    pub resets: u64,
    /// Accesses that reached the host (`env.ld`/`env.st`: software TLB miss,
    /// fault, MMIO).
    pub host_lds: u64,
    pub host_sts: u64,
    /// Why the epoch changed: translation registers, TLBI, code
    /// invalidation.
    pub epochs_regs: u64,
    pub epochs_tlbi: u64,
    pub epochs_code: u64,
    /// Changes of the table bases (TTBR0/TTBR1 without the ASID) between runs.
    pub base_switches: u64,
    /// TLBIs by VA or ASID handled without a new epoch (runs that saw some).
    pub tlbi_partial: u64,
    /// Entries from the host found in the jump cache (no lookup).
    pub jc_probes: u64,
    /// Jump-cache hits on the first fetch after an in-region TTBR change.
    pub regime_probes: u64,
    /// Lookups that reused a remembered fetch translation (ADR 0041).
    pub memo_hits: u64,
    /// MSR TTBR0/TTBR1 in a region followed within the same run (ADR 0041).
    pub regime_switches: u64,
    /// Evictions of unused modules instead of a reset, and modules evicted
    /// (ADR 0041).
    pub evictions: u64,
    pub evicted_modules: u64,
    /// Region calls by the dispatcher, with `SysJitConfig::names` (ADR 0041).
    pub dispatches: u64,
    /// Tail calls between the regions of a module, with `SysJitConfig::names`
    /// (ADR 0049).
    pub chains: u64,
    /// Regions that returned `CHAIN` (the next region in another module,
    /// called by the dispatcher without a lookup), with `SysJitConfig::names`.
    pub chain_calls: u64,
    /// `NEXT` exits of the regions by kind (`translate::Exit`: in the page,
    /// BL out, other out, RET, BR, BLR, step limit), with `SysJitConfig::names`.
    pub exits: [u64; translate::N_EXITS],
    /// Bytes of WebAssembly compiled (modules and dispatcher).
    pub wasm_bytes: u64,
    /// Resolves that found a ready region (the rest send the dispatcher back
    /// to the host).
    pub resolve_hits: u64,
    /// Lookups by [`SysJit::run`] (not the resolves) and their outcome: a new
    /// cold entry, an entry below the hot threshold, a region waiting for
    /// compilation (pending), the interpreter for one
    /// instruction (misaligned, fetch fault, untranslated).
    pub lookups: u64,
    pub look_new: u64,
    pub look_cold: u64,
    pub look_wait: u64,
    pub look_one: u64,
    /// Runs that ended with [`Next::Cold`] and [`Next::One`].
    pub run_cold: u64,
    pub run_one: u64,
    /// Jump cache installs that pushed a valid entry of another `pc` out of
    /// the second way, and installs over the same `pc` with another context.
    pub jc_evicts: u64,
    pub jc_ctx: u64,
    /// Entries of the block map now (a gauge, not a counter).
    pub map_entries: u64,
    /// Lookups answered by the cold front ([`Cache::front`]) without the map.
    pub front_hits: u64,
    /// Why the accesses that reached the host (`host_lds`, `host_sts`) left
    /// the software TLB, by [`Why`] (ADR 0060).
    pub ld_why: [u64; N_WHY],
    pub st_why: [u64; N_WHY],
    /// Of `host_lds`/`host_sts`, those at EL0 (with the EL0 permissions).
    pub ld_el0: u64,
    pub st_el0: u64,
    /// Valid software TLB entries emptied by flushes (all causes) and, of
    /// those, by a change of table base (another process).
    pub flushed_entries: u64,
    pub flushed_base: u64,
    /// Software TLB entries looked at by flushes and range TLBIs.
    pub tlb_scanned: u64,
    /// Cores in parallel (ADR 0068): modules this JIT compiled and published
    /// to the other cores, modules another core published that this one
    /// instantiated, and regions it took from them instead of compiling.
    pub published: u64,
    pub adopted_modules: u64,
    pub adopted: u64,
}

/// Why an access reached the host (`SysJitStats::ld_why`/`st_why`, ADR 0060).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(usize)]
pub enum Why {
    /// Refused before translating: crossing a page, an alignment fault with
    /// SCTLR_EL1.A, big-endian.
    Cross,
    /// MMU fault (translation, permission, alignment on Device memory).
    Fault,
    /// Not RAM (MMIO).
    Mmio,
    /// LDTR/STTR at EL1 while the EL0 tables belong to other table bases.
    Unpriv,
    /// RAM the engine cannot reach: never in the TLB.
    NoFill,
    /// Unaligned access without an entry in the unaligned TLB.
    Unaligned,
    /// Empty slot, the page was not the last one there.
    Cold,
    /// Empty slot, the page was the last one there (emptied by a flush).
    Flushed,
    /// Another page in the slot.
    Conflict,
    /// Another page in the slot, which pushed this one out.
    PingPong,
    /// The same page with another top byte (TBI) in the slot.
    Tbi,
    /// The page is in the slot: the path did not look.
    Present,
    /// A store to a page with blocks (watched code): never in the write TLB.
    Watched,
    /// A store to a page a deferred snapshot still has to copy (ADR 0046).
    Trapped,
    /// DC ZVA on a page not (yet) in the unaligned write TLB.
    Zva,
}

pub const N_WHY: usize = Why::Zva as usize + 1;

/// Outcome of [`SysJit::run`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SysRun {
    /// Steps executed by the blocks.
    pub steps: u64,
    /// What to do next.
    pub next: Next,
    /// Of `steps`, those the regions already added to the shared clock
    /// (`Clock::shared`); 0 otherwise.
    pub flushed: u64,
}

/// After a JIT run.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Next {
    /// Steps exhausted: the JIT can be called again.
    Jit,
    /// The next instruction goes to the interpreter (fault, MMIO access, SVC,
    /// untranslated instruction, block longer than the remaining steps); afterwards
    /// the JIT can be called again.
    One,
    /// Cold code (or waiting for compilation): better to interpret
    /// up to the next jump before calling the JIT again.
    Cold,
}

/// Hash for integer keys (addresses, pages): the lookup happens on every
/// entry from the host.
#[derive(Default)]
struct U64Hasher(u64);

impl Hasher for U64Hasher {
    fn finish(&self) -> u64 {
        self.0
    }
    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.0 = (self.0.rotate_left(8) ^ b as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15);
        }
    }
    fn write_u64(&mut self, v: u64) {
        let h = (self.0 ^ v).wrapping_mul(0x9E37_79B9_7F4A_7C15);
        self.0 = h ^ (h >> 32);
    }
}

type FastMap<K, V> = HashMap<K, V, BuildHasherDefault<U64Hasher>>;

/// Key of a block: `pc` and the parameters of [`SysTarget`] in one byte.
type Key = (u64, u8);

fn flags(sys: SysTarget) -> u8 {
    sys.el
        | (sys.tbi0 as u8) << 1
        | (sys.tbi1 as u8) << 2
        | (sys.spsel as u8) << 3
        | (sys.fp as u8) << 4
        | (sys.cntk & 3) << 5
}

/// VA[55:30]: the 1 GiB region (the largest block with 4 KiB granules)
/// that a TLBI by VA may have changed.
const RANGE: u64 = ((1 << 56) - 1) & !((1 << 30) - 1);

/// ASID field of TTBR0_EL1/TTBR1_EL1.
const TTBR_ASID: u64 = 0xffff << 48;

/// Half of the address space of `va`: 1 for TTBR1 (bit 55, which selects
/// the table with and without TBI; with TBI off an address whose top bits
/// differ from bit 55 does not translate at all).
fn half(va: u64) -> u8 {
    (va >> 55 & 1) as u8
}

/// Software TLB entries filled for one (EL, half of the address space),
/// with the table base they were filled under.
struct TlbGroup {
    key: Option<u64>,
    /// Offsets in the engine's memory of the entries filled, each once.
    filled: Vec<u32>,
    /// Which slots (all the tables, [`area::TLB_TABLES`]) are in `filled`.
    listed: Vec<u64>,
    /// Too many to track: flush by scanning.
    overflow: bool,
}

impl Default for TlbGroup {
    fn default() -> Self {
        let bits = (area::TLB_TABLES * area::TLB_ENTRIES) as usize;
        TlbGroup { key: None, filled: Vec::new(), listed: vec![0; bits.div_ceil(64)], overflow: false }
    }
}

impl TlbGroup {
    /// Entries tracked at most before flushing by scanning.
    const MAX: usize = 4096;

    /// Lists the entry at offset `e`, slot `i` of all the tables (ADR 0060:
    /// once, so that the list is bounded by the slots, not by the fills).
    fn note(&mut self, e: u32, i: usize) {
        if self.overflow || self.listed[i / 64] >> (i % 64) & 1 != 0 {
            return;
        }
        if self.filled.len() >= Self::MAX {
            self.overflow = true;
            self.filled = Vec::new();
            self.listed.fill(0);
        } else {
            self.listed[i / 64] |= 1 << (i % 64);
            self.filled.push(e);
        }
    }
}

/// Bits of the region parameters in the context (`ctx = epoch << CTX_SHIFT
/// | parameters`).
const CTX_SHIFT: u32 = 7;

/// The translation parameters for the current CPU state (`yields` and
/// `parallel`: the JIT's settings, [`SysJit::set_yields`],
/// [`SysJit::set_parallel`]).
pub fn target(cpu: &Cpu, yields: bool, parallel: bool) -> SysTarget {
    let t = cpu.sys.tcr_el1;
    // CPACR_EL1.FPEN like `Cpu::fp_trapped`: 11 no trap, 01 EL0 only.
    let fp = match cpu.sys.cpacr_el1 >> cpacr::FPEN_SHIFT & 3 {
        0b11 => true,
        0b01 => cpu.sys.el == 1,
        _ => false,
    };
    // CNTKCTL_EL1: counts only at EL0 (at EL1 CNTPCT/CNTVCT can always be read).
    let k = cpu.sys.cntkctl_el1;
    let cntk = if cpu.sys.el == 0 {
        (k & cntkctl::EL0PCTEN != 0) as u8 | ((k & cntkctl::EL0VCTEN != 0) as u8) << 1
    } else {
        0
    };
    SysTarget {
        el: cpu.sys.el,
        tbi0: t & tcr::TBI0 != 0,
        tbi1: t & tcr::TBI1 != 0,
        spsel: cpu.sys.spsel,
        fp,
        cntk,
        yields,
        parallel,
    }
}

/// A compiled module and what eviction needs to know (ADR 0041).
struct Mod<M> {
    /// Only held: dropping it frees the engine's module (ADR 0041).
    _m: M,
    /// Looked up (entered through the host) since the last eviction.
    used: Cell<bool>,
    /// Published to the other cores under this id (ADR 0068): withdrawn
    /// when the module goes.
    published: Option<(std::sync::Arc<CodeShare>, u32)>,
}

impl<M> Drop for Mod<M> {
    fn drop(&mut self) {
        if let Some((share, id)) = &self.published {
            share.withdraw(*id);
        }
    }
}

/// Modules compiled between two jump cache refreshes (ADR 0041): after one,
/// every region entered is looked up again and marks its module, so the
/// marks say which modules were entered since the last eviction.
const SWEEP_MODULES: u32 = 1024;

/// An entry of a compiled region.
struct Compiled<M> {
    module: Rc<Mod<M>>,
    /// Table entry.
    slot: u32,
    /// Maximum steps of the base entry block.
    max_steps: u8,
    /// Index of the base entry block (`JitState::entry`).
    bb: u8,
}

/// The entries of a compiled region: (address, entry); the first
/// is the start of the region.
type Entries<M> = Rc<[(u64, Rc<Compiled<M>>)]>;

/// A block for a physical page: compiled, or `None` if the first
/// instruction is not translated.
struct Variant<M> {
    pa: u64,
    block: Option<Rc<Compiled<M>>>,
}

struct Entry<M> {
    /// Entries seen with the interpreter.
    seen: u32,
    variants: Vec<Variant<M>>,
    /// The fetch translation last checked for this `pc` (ADR 0041):
    /// (jump cache context, [`Cache::inval_gen`], physical address). Within a
    /// context it cannot change (the guarantee the jump cache relies on), so
    /// a lookup with the same context and no partial TLBI since skips the MMU.
    memo: Option<(u32, u32, u64)>,
    /// The compiled and ready variant last found (ADR 0041): its physical
    /// address and jump cache word, in the entry itself (a lookup is a chain
    /// of cache misses otherwise). Cleared whenever `variants` changes.
    hot: Option<(u64, u32)>,
    /// Looked up hot since the last eviction: the eviction marks the modules
    /// of its variants.
    used: bool,
}

impl<M> Default for Entry<M> {
    fn default() -> Self {
        Entry { seen: 0, variants: Vec::new(), memo: None, hot: None, used: false }
    }
}

/// A slot of [`Cache::front`]: a cold key and its entries so far.
#[derive(Clone, Copy)]
struct FrontSlot {
    pc: u64,
    seen: u32,
    fl: u8,
}

impl FrontSlot {
    /// No key: the flags of a real key are below 0x80 ([`flags`]).
    const EMPTY: FrontSlot = FrontSlot { pc: 0, fl: 0xff, seen: 0 };

    fn key(self) -> Key {
        (self.pc, self.fl)
    }
}

/// 16 bytes each. A larger front keeps cold addresses from repeatedly
/// moving into the (much larger) map during application startup.
const FRONT_SLOTS: usize = 1 << 16;
const ONE_SLOTS: usize = 1024;

fn front_index(key: Key) -> usize {
    let h = ((key.0 >> 2) ^ (key.1 as u64) << 57).wrapping_mul(0x9E37_79B9_7F4A_7C15);
    (h >> (64 - FRONT_SLOTS.trailing_zeros())) as usize
}

/// The jump cache word of a compiled region entry (`area::JC`):
/// `entry << 26 | slot << 8 | maximum steps`.
fn jc_word<M>(c: &Compiled<M>) -> u32 {
    (c.bb as u32) << 26 | c.slot << 8 | c.max_steps as u32
}

/// A hot block waiting for compilation.
struct Pending {
    key: Key,
    pa: u64,
    words: Vec<u32>,
    block: Region,
}

/// What a dispatcher run means for the rest of [`SysJit::run`].
enum Flow {
    /// Go on from the new `pc`.
    Go,
    /// The translation regime changed (MSR TTBR): go on after
    /// [`SysJit::switch_regime`].
    Regime,
    /// The run ends: what comes next.
    End(Next),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Look {
    /// A ready region: its jump cache word.
    Hot(u32),
    Translate(u64),
    One,
    Cold,
}

// Group jump cache pairs by VA range. A TLBI used to inspect all
// 32K slots for each address invalidation, on every virtual CPU.
// One bit per pair covers both ways, even when install_jc moves one
// into the other way. Hash collisions add candidates, never misses.
struct JumpIndex {
    words: Box<[u64]>,
    // Each nonempty word occurs exactly once. Many broadcasts target
    // ranges that contain no code on this core.
    active: Box<[Vec<usize>]>,
}

impl JumpIndex {
    const WORDS: usize = area::JC_ENTRIES as usize / 128;
    const BUCKETS: usize = 256;

    fn new() -> Self {
        Self {
            words: vec![0; Self::WORDS * Self::BUCKETS].into_boxed_slice(),
            active: vec![Vec::new(); Self::BUCKETS].into_boxed_slice(),
        }
    }

    fn bucket(va: u64) -> usize {
        let v = (va & RANGE) >> 30;
        ((v ^ (v >> 8) ^ (v >> 16) ^ (v >> 24)) as usize) & (Self::BUCKETS - 1)
    }

    fn insert(&mut self, pc: u64, ctx: u32) {
        let pair = area::jc_slot(pc, ctx) >> 1;
        let bucket = Self::bucket(pc);
        let i = pair / 64;
        let word = &mut self.words[bucket * Self::WORDS + i];
        if *word == 0 {
            self.active[bucket].push(i);
        }
        *word |= 1u64 << (pair & 63);
    }

    fn invalidate(&mut self, range: u64, mem: &mut [u8], base: usize) {
        let bucket = Self::bucket(range);
        let at = bucket * Self::WORDS;
        let words = &mut self.words[at..at + Self::WORDS];
        self.active[bucket].retain(|&i| {
            let bits = &mut words[i];
            let mut candidates = *bits;
            while candidates != 0 {
                let j = candidates.trailing_zeros() as usize;
                candidates &= candidates - 1;
                let pair = base + (64 * i + j) * 32;
                let mut keep = false;
                for e in [pair, pair + 16] {
                    if state::read_u32(mem, e, 8) != 0 {
                        let va = state::read_u64(mem, e, 0);
                        if va & RANGE == range {
                            mem[e..e + 16].fill(0);
                        } else if Self::bucket(va) == bucket {
                            keep = true;
                        }
                    }
                }
                if !keep {
                    *bits &= !(1u64 << j);
                }
            }
            *bits != 0
        });
    }
}

/// Index software TLB slots by the guest mapping that supplied them.
/// A TLBI inside a large block must evict every cached slice of the block.
/// A TLBI on one 4 KiB mapping may leave the adjacent mappings alone.
/// A slot can only be in one bucket. Reuse relinks the same node.
/// Full or permission-only flushes can leave empty slots on a list:
/// the live tag is authoritative, and every refill relinks the node.
#[derive(Clone, Copy, Default)]
struct Link {
    prev: u16,
    next: u16,
}
struct DataIndex {
    links: Box<[Link]>,
    shifts: Box<[u8]>,
}
impl DataIndex {
    const SLOTS: usize = (area::TLB_TABLES * area::TLB_ENTRIES) as usize;
    const HEADS: usize = 1 << 14;
    const PAGE: u64 = ((1 << 56) - 1) & !4095;
    fn new() -> Self {
        const {
            assert!(Self::SLOTS + Self::HEADS <= u16::MAX as usize);
        }
        Self {
            links: vec![Link::default(); 1 + Self::SLOTS + Self::HEADS].into_boxed_slice(),
            shifts: vec![0; Self::SLOTS].into_boxed_slice(),
        }
    }
    #[inline]
    fn head(va: u64, shift: u8) -> usize {
        let v = (va & Self::PAGE) >> shift;
        1 + Self::SLOTS + (v.wrapping_mul(0x9e3779b97f4a7c15) >> (64 - Self::HEADS.trailing_zeros())) as usize
    }
    fn unlink(&mut self, n: usize) {
        let Link { prev, next } = self.links[n];
        if prev != 0 {
            self.links[prev as usize].next = next;
            if next != 0 {
                self.links[next as usize].prev = prev;
            }
            self.links[n] = Link::default();
        }
    }
    fn insert(&mut self, va: u64, i: usize, shift: u8) {
        let n = i + 1;
        self.unlink(n);
        self.shifts[i] = shift;
        let h = Self::head(va, shift);
        let next = self.links[h].next;
        self.links[n] = Link { prev: h as u16, next };
        if next != 0 {
            self.links[next as usize].prev = n as u16;
        }
        self.links[h].next = n as u16;
    }
    fn invalidate(
        &mut self,
        va: u64,
        m: &mut [u8],
        base: usize,
        victims: &mut [u64],
        stats: &mut SysJitStats,
    ) {
        // A 4 KiB granule permits 4 KiB pages, 2 MiB and 1 GiB blocks.
        // Match VA[55:shift] across ASIDs, ignoring any top byte tag.
        for shift in [12, 21, 30] {
            let mut n = self.links[Self::head(va, shift)].next as usize;
            while n != 0 {
                let i = n - 1;
                let next = self.links[n].next as usize;
                stats.tlb_scanned += 1;
                let tag = state::read_u64(m, base + i * 16, 0);
                if tag == area::TLB_INVALID {
                    self.unlink(n);
                } else if self.shifts[i] == shift && ((tag ^ va) & Self::PAGE) >> shift == 0 {
                    victims[i] = tag;
                    state::write_u64(m, base + i * 16, 0, area::TLB_INVALID);
                    stats.flushed_entries += 1;
                    self.unlink(n);
                }
                n = next;
            }
        }
    }
}

/// The known blocks, separate from the engine: the host consults them
/// (`resolve`) while the engine runs the dispatcher.
struct Cache<M> {
    jump_index: JumpIndex,
    data_index: DataIndex,
    blocks: FastMap<Key, Entry<M>>,
    /// The cold front of `blocks`: the counts of recently entered cold code
    /// (no variant, below the hot threshold), direct-mapped and small enough
    /// to stay in the host's caches. A key is in the front or in the map,
    /// never both; together they count exactly what the map alone would.
    front: Box<[FrontSlot]>,
    /// Untranslated first instructions by PC, complete context and
    /// translation generation. A hit still executes the real instruction
    /// in the interpreter, including its fetch and permission checks.
    one: Box<[(u64, u32, u32)]>,
    /// Physical page → keys with variants in that page.
    pages: FastMap<u64, Vec<Key>>,
    /// Modules compiled by (key, instructions): the same code at the
    /// same virtual address (another physical page, another
    /// process) is not recompiled.
    compiled: HashMap<(Key, Vec<u32>), Entries<M>>,
    pending: Vec<Pending>,
    /// Block requests pending since the last compilation.
    pending_hits: usize,
    /// Table chunks handed out so far (`batch` entries each), and the free
    /// ones (ADR 0041).
    next_chunk: u32,
    free_chunks: Vec<u32>,
    /// Live modules with their chunk, and the evicted ones not yet dropped
    /// (their chunk is free once nothing refers to them).
    modules: Vec<(std::rc::Weak<Mod<M>>, u32)>,
    retired: Vec<(std::rc::Weak<Mod<M>>, u32)>,
    /// Modules compiled since the last [`SysJit::refresh_marks`].
    since_sweep: u32,
    /// Instruction-fetch contexts use the selected root, address half
    /// and EL. Lower addresses also include the active ASID, so ASIDE1
    /// can retire just the matching lower contexts. Upper contexts are
    /// shared and must be retired on every ASIDE1.
    fetch_asid: u16,
    ids: FastMap<(u8, u64), u32>,
    last_ctx: [Option<(u64, u32)>; 4],
    /// Last context number handed out.
    next_id: u32,
    /// Generation of the partial TLBIs (by VA): a remembered fetch
    /// translation ([`Entry::memo`]) is valid only in its own.
    inval_gen: u32,
    /// Table bases (TTBR0/TTBR1 without the ASID) of the current regime.
    lo: u64,
    hi: u64,
    /// EL0 and EL1 table pairs, followed by their alternate pairs.
    /// Keep a second user mapping for temporary kernel copies.
    groups: [TlbGroup; 8],
    user_alt: bool,
    kernel_alt: bool,
    hot_threshold: u32,
    /// The outcome of a resolve that found no ready region: (`pc`, context,
    /// outcome). The dispatcher returns to [`SysJit::run`] at once, which
    /// takes it instead of probing the jump cache and looking up again.
    missed: Option<(u64, u32, Look)>,
    /// Address of `JitState` in the engine's memory.
    at: usize,
    /// Same address as seen by generated code. Browser workers own
    /// separate JIT buffers within the shared Wasm linear memory.
    wasm_at: u32,
    stats: SysJitStats,
    /// For every software TLB slot (all 8 tables): the last valid tag that
    /// left it (overwritten or flushed). Measurements only ([`Why`]).
    victims: Box<[u64]>,
}

/// Offset relative to the first bank in the JIT state area.
fn bank_offset(group: usize) -> usize {
    if group >= 4 { area::BANK_STRIDE as usize } else { 0 }
}

impl<M> Cache<M> {
    fn group(&self, el: u8) -> usize {
        let alt = if el == 0 { self.user_alt } else { self.kernel_alt };
        el as usize * 2 + if alt { 4 } else { 0 }
    }
    fn new(hot_threshold: u32, at: usize) -> Self {
        Cache {
            jump_index: JumpIndex::new(),
            data_index: DataIndex::new(),
            blocks: FastMap::default(),
            front: vec![FrontSlot::EMPTY; FRONT_SLOTS].into_boxed_slice(),
            one: vec![(0, 0, 0); ONE_SLOTS].into_boxed_slice(),
            pages: FastMap::default(),
            compiled: HashMap::new(),
            pending: Vec::new(),
            pending_hits: 0,
            next_chunk: 0,
            free_chunks: Vec::new(),
            modules: Vec::new(),
            retired: Vec::new(),
            since_sweep: 0,
            fetch_asid: 0,
            ids: FastMap::default(),
            next_id: 0,
            last_ctx: [None; 4],
            inval_gen: 0,
            lo: 0,
            hi: 0,
            groups: Default::default(),
            user_alt: false,
            kernel_alt: false,
            hot_threshold,
            missed: None,
            at,
            wasm_at: at as u32,
            stats: SysJitStats::default(),
            victims: vec![area::TLB_INVALID; area::TLB_TABLES as usize * area::TLB_ENTRIES as usize]
                .into_boxed_slice(),
        }
    }

    /// Empties TLB group `g` (`el * 2 + half`): the entries it filled, or,
    /// if it lost count, every entry of its EL whose page is in its half.
    fn flush_group(&mut self, m: &mut [u8], g: usize, writes_only: bool) -> u64 {
        let at = self.at;
        // In place: the list keeps its allocation (ADR 0041: with the software
        // PAN's TTBR0 switches followed within the run, this runs at every
        // kernel entry and exit).
        let group = &mut self.groups[g];
        let victims = &mut self.victims;
        let mut n = 0u64;
        let mut scanned = 0u64;
        let is_write = |e: usize| ((e - at - area::TLB as usize) / area::TLB_SIZE as usize) & 1 == 1;
        let invalid = area::TLB_INVALID.to_le_bytes();
        if group.overflow {
            let (el, h) = (((g / 2) % 2) as u8, (g % 2) as u8);
            for write in [false, true] {
                if writes_only && !write {
                    continue;
                }
                for t in [area::tlb(el, write), area::tlb_u(el, write), area::tlb2(el, write)] {
                    scanned += area::entries(el) as u64;
                    for i in 0..area::entries(el as u8) as usize {
                        let e = at + bank_offset(g) + t as usize + i * 16;
                        let tag = state::read_u64(m, e, 0);
                        if tag != area::TLB_INVALID && half(tag) == h {
                            m[e..e + 8].copy_from_slice(&invalid);
                            victims[(e - at - area::TLB as usize) / 16] = tag;
                            n += 1;
                        }
                    }
                }
            }
            // The read tables were not looked at: the count stays lost.
            group.overflow = writes_only;
            group.filled.clear();
        } else {
            let TlbGroup { filled, listed, .. } = group;
            scanned += filled.len() as u64;
            filled.retain(|&e| {
                let e = e as usize;
                if writes_only && !is_write(e) {
                    true
                } else {
                    let i = (e - at - area::TLB as usize) / 16;
                    let tag = state::read_u64(m, e, 0);
                    if tag != area::TLB_INVALID {
                        victims[i] = tag;
                        n += 1;
                    }
                    m[e..e + 8].copy_from_slice(&invalid);
                    listed[i / 64] &= !(1 << (i % 64));
                    false
                }
            });
        }
        self.stats.flushed_entries += n;
        self.stats.tlb_scanned += scanned;
        n
    }

    /// Rebind only on a real access. Linux often changes TTBR0 briefly
    /// on a kernel transition. Flushing all the user entries on each
    /// transition wastes translations even when no user data is touched.
    fn bind_tables(&mut self, mem: &mut [u8], el: usize) {
        let mut first = self.group(el as u8);
        // User copies alternate between lower table bases. Kernel
        // transitions alternate between the trampoline and full upper
        // mappings. Each EL has two banks, each tagged by both bases.
        let (key, offset, alt) = if el == 0 {
            (self.lo, area::USER_BASE, &mut self.user_alt)
        } else {
            (self.hi, area::KERNEL_BASE, &mut self.kernel_alt)
        };
        if self.groups[first + el].key.is_some_and(|k| k != key) {
            *alt = !*alt;
            first ^= 4;
        }
        state::write_u32(mem, self.at, offset, self.wasm_at + bank_offset(first) as u32);
        for (h, key) in [self.lo, self.hi].into_iter().enumerate() {
            let g = first + h;
            if self.groups[g].key != Some(key) {
                self.stats.flushed_base += self.flush_group(mem, g, false);
                self.groups[g].key = Some(key);
            }
        }
    }

    /// The EL0 software TLB groups were filled under the current table bases:
    /// their entries give what an access with EL0 permissions gives now, so
    /// LDTR/STTR at EL1 may use them and fill them (ADR 0041).
    fn utlb_ok(&self) -> bool {
        let first = self.group(0);
        self.groups[first].key == Some(self.lo) && self.groups[first + 1].key == Some(self.hi)
    }

    // Keep ASID selection and width identical to the architectural MMU.
    // TCR.A1 can select TTBR1 even when an instruction uses TTBR0.
    fn select_asid(&mut self, r: &TranslationRegs) {
        self.fetch_asid = MmuRegs { tcr: r.tcr, ttbr0: r.ttbr0, ttbr1: r.ttbr1, ..MmuRegs::default() }.asid();
    }

    fn invalidate_asids(&mut self, asids: &[u16]) {
        // IDs are never reassigned before new_epoch clears all the tags.
        // Old jump targets, fetch memos and interpreter hints therefore
        // become unreachable without a scan of all compiled regions.
        self.last_ctx.fill(None);
        self.ids.retain(|&(slot, tag), _| slot & 1 == 0 && !asids.contains(&((tag >> 48) as u16)));
    }

    /// The table for instruction fetches is selected by PC[55].
    /// In particular, changing TTBR0 for a user copy need not evict
    /// kernel jump targets in TTBR1. The dispatcher stays in one half
    /// until resolve returns to the outer loop. Regime changes and TLBIs
    /// still invalidate the corresponding fetches as before.
    #[inline]
    fn ctx(&mut self, fl: u8, pc: u64) -> u32 {
        let h = half(pc);
        let slot = (fl & 1) * 2 + h;
        let base = if h == 0 { self.lo | (self.fetch_asid as u64) << 48 } else { self.hi };
        if let Some((tag, id)) = self.last_ctx[slot as usize]
            && tag == base
        {
            return id << CTX_SHIFT | fl as u32;
        }
        let key = (slot, base);
        let next = &mut self.next_id;
        let id = *self.ids.entry(key).or_insert_with(|| {
            *next += 1;
            *next
        });
        self.last_ctx[slot as usize] = Some((base, id));
        id << CTX_SHIFT | fl as u32
    }

    /// A key in the front has neither a compiled variant nor a jump
    /// target. Only count entries strictly below promotion. On a miss
    /// leave everything untouched for the full lookup, which also handles
    /// pending translations and collisions.
    #[inline]
    fn still_cold(&mut self, key: Key) -> bool {
        if self.hot_threshold <= 1 || key.0 & 3 != 0 {
            return false;
        }
        let f = &mut self.front[front_index(key)];
        if f.key() != key || f.seen + 1 >= self.hot_threshold {
            return false;
        }
        f.seen += 1;
        self.stats.lookups += 1;
        self.stats.look_cold += 1;
        self.stats.front_hits += 1;
        true
    }

    /// Looks up the block of `pc` for the physical page the CPU would
    /// read it from now (same translation as the interpreter's fetch) and
    /// counts the entries of untranslated ones.
    #[allow(clippy::too_many_arguments)]
    fn lookup(
        &mut self,
        pc: u64,
        fl: u8,
        ctx: u32,
        regs: &TranslationRegs,
        el: u8,
        mmu: &mut Mmu,
        phys: &mut dyn SysPhys,
    ) -> Look {
        self.stats.lookups += 1;
        if !pc.is_multiple_of(4) {
            self.stats.look_one += 1;
            return Look::One;
        }
        // Cold code (no variant and below the threshold): the fetch
        // translation is not needed. Count as before (the interpreter will
        // execute the same instructions anyway, even if the fetch fails).
        // Its count is in the cold front when there (no map lookup: the map
        // is large, and this runs at every entry into cold code), otherwise
        // in the map; one hash lookup for everything else (ADR 0041).
        let threshold = self.hot_threshold;
        let generation = self.inval_gen;
        let key = (pc, fl);
        let mut seen = 0;
        if threshold > 1 {
            let f = &mut self.front[front_index(key)];
            if f.key() == key {
                if f.seen + 1 < threshold {
                    f.seen += 1;
                    self.stats.look_cold += 1;
                    self.stats.front_hits += 1;
                    return Look::Cold;
                }
                // At the threshold: into the map, where it goes on.
                seen = f.seen;
                *f = FrontSlot::EMPTY;
            }
        }
        let one = front_index(key) & (ONE_SLOTS - 1);
        if self.one[one] == (pc, ctx, generation) {
            self.stats.look_one += 1;
            return Look::One;
        }
        let e = match self.blocks.entry(key) {
            std::collections::hash_map::Entry::Occupied(o) => {
                let e = o.get();
                if threshold > 1
                    && e.variants.is_empty()
                    && e.memo.is_none()
                    && e.hot.is_none()
                    && e.seen.saturating_add(1) < threshold
                {
                    // Cold and nothing else: back to the front.
                    let seen = e.seen + 1;
                    o.remove();
                    self.stats.look_cold += 1;
                    self.put_front(key, seen);
                    return Look::Cold;
                }
                o.into_mut()
            }
            std::collections::hash_map::Entry::Vacant(v) => {
                if seen > 0 {
                    v.insert(Entry { seen, ..Entry::default() })
                } else if threshold > 1 {
                    self.stats.look_new += 1;
                    self.put_front(key, 1);
                    return Look::Cold;
                } else {
                    v.insert(Entry::default())
                }
            }
        };
        let stats = &mut self.stats;
        if e.variants.is_empty() && e.seen.saturating_add(1) < threshold {
            stats.look_cold += 1;
            e.seen += 1;
            return Look::Cold;
        }
        let pa = match e.memo.filter(|m| m.0 == ctx && m.1 == generation) {
            Some((_, _, pa)) => {
                stats.memo_hits += 1;
                pa
            }
            None => {
                let mut ram = RamOnly(phys);
                let mut bus = MmuBus::new(mmu, &mut ram);
                match bus.translate(regs, pc, AccessReq { access: Access::Fetch, el, aligned: true }) {
                    Ok(pa) => pa,
                    Err(_) => {
                        stats.look_one += 1;
                        return Look::One;
                    }
                }
            }
        };
        e.memo = Some((ctx, generation, pa));
        if let Some((_, w)) = e.hot.filter(|h| h.0 == pa) {
            e.used = true;
            return Look::Hot(w);
        }
        if let Some(v) = e.variants.iter().find(|v| v.pa == pa) {
            return match &v.block {
                Some(c) => {
                    let w = jc_word(c);
                    e.hot = Some((pa, w));
                    e.used = true;
                    Look::Hot(w)
                }
                None => {
                    self.one[one] = (pc, ctx, generation);
                    stats.look_one += 1;
                    Look::One
                }
            };
        }
        e.seen = e.seen.saturating_add(1);
        if e.seen < threshold {
            stats.look_cold += 1;
            Look::Cold
        } else {
            Look::Translate(pa)
        }
    }

    /// Makes `keys` hot at once ([`SysJit::seed_hot`]): one entry short of
    /// the threshold, so the next lookup translates.
    fn seed(&mut self, keys: &[Key]) {
        let threshold = self.hot_threshold;
        if threshold <= 1 {
            return;
        }
        for &key in keys {
            // A key is in the front or in the map, never both.
            let f = &mut self.front[front_index(key)];
            let seen = if f.key() == key { std::mem::replace(f, FrontSlot::EMPTY).seen } else { 0 };
            let e = self.blocks.entry(key).or_default();
            e.seen = e.seen.max(seen).max(threshold - 1);
        }
    }

    /// Puts the cold `key` (not in the map) in the front with count `seen`;
    /// the key it replaces goes to the map with its count.
    fn put_front(&mut self, key: Key, seen: u32) {
        let f = &mut self.front[front_index(key)];
        let old = std::mem::replace(f, FrontSlot { pc: key.0, fl: key.1, seen });
        if old.key() != FrontSlot::EMPTY.key() {
            let prev = self.blocks.insert(old.key(), Entry { seen: old.seen, ..Entry::default() });
            debug_assert!(prev.is_none(), "a key in the front is not in the map");
        }
    }

    /// The count of `key` in the front, which it leaves (0 if not there).
    fn take_front(&mut self, key: Key) -> u32 {
        let f = &mut self.front[front_index(key)];
        if f.key() == key { std::mem::replace(f, FrontSlot::EMPTY).seen } else { 0 }
    }

    /// Maximum steps of the jump cache entry of `pc`, if it is valid for `ctx`.
    /// The two entries (ways) where `pc` can be: `i` and `i ^ 1` (ADR 0041).
    fn jc_ways(&self, pc: u64, ctx: u32) -> (usize, usize) {
        let i = area::jc_slot(pc, ctx);
        let base = self.at + area::JC as usize;
        (base + i * 16, base + (i ^ 1) * 16)
    }

    fn probe_jc(&self, mem: &[u8], pc: u64, ctx: u32) -> Option<u8> {
        let (a, b) = self.jc_ways(pc, ctx);
        [a, b].into_iter().find_map(|e| {
            let hit = state::read_u64(mem, e, 0) == pc && state::read_u32(mem, e, 8) == ctx;
            hit.then(|| state::read_u32(mem, e, 12) as u8)
        })
    }

    /// Jump cache entry: `pc` → block, valid for `ctx`, in the first way; the
    /// entry it replaces, if for another key, moves to the second (2-way,
    /// ADR 0041).
    fn install_jc(&mut self, mem: &mut [u8], pc: u64, ctx: u32, w: u32) {
        self.jump_index.insert(pc, ctx);
        let (e, second) = self.jc_ways(pc, ctx);
        let first = state::read_u32(mem, e, 8);
        // Keep a surviving second way if an invalidation freed the
        // first one. Keys include the translation context even at one PC.
        if first != 0 && (state::read_u64(mem, e, 0) != pc || first != ctx) {
            if state::read_u64(mem, e, 0) == pc {
                self.stats.jc_ctx += 1;
            }
            let old = state::read_u32(mem, second, 8);
            if old != 0 && (old != ctx || state::read_u64(mem, second, 0) != pc) {
                self.stats.jc_evicts += 1;
            }
            mem.copy_within(e..e + 16, second);
        }
        mem[e..e + 8].copy_from_slice(&pc.to_le_bytes());
        mem[e + 8..e + 12].copy_from_slice(&ctx.to_le_bytes());
        mem[e + 12..e + 16].copy_from_slice(&w.to_le_bytes());
    }

    /// Records the entries of a region of `key` at the physical page of
    /// `pa`: the start always, the other base blocks only where there is not
    /// already a compiled block (no duplicated code for returns and jumps
    /// inside the region).
    fn record_entries(&mut self, key: Key, pa: u64, entries: &Entries<M>) {
        for (i, (epc, c)) in entries.iter().enumerate() {
            let k = (*epc, key.1);
            let epa = pa.wrapping_add(epc.wrapping_sub(key.0));
            if i > 0
                && self
                    .blocks
                    .get(&k)
                    .is_some_and(|e| e.variants.iter().any(|v| v.pa == epa && v.block.is_some()))
            {
                continue;
            }
            self.record(k, epa, Some(c.clone()));
        }
    }

    fn record(&mut self, key: Key, pa: u64, block: Option<Rc<Compiled<M>>>) {
        self.one[front_index(key) & (ONE_SLOTS - 1)] = (0, 0, 0);
        let seen = self.take_front(key);
        let e = self.blocks.entry(key).or_insert_with(|| Entry { seen, ..Entry::default() });
        e.variants.retain(|v| v.pa != pa);
        e.hot = block.as_ref().map(|c| (pa, jc_word(c)));
        e.variants.push(Variant { pa, block });
        self.pages.entry(pa >> 12).or_default().push(key);
    }
}

/// A module another core published, instantiated here (ADR 0068): the
/// module and its first table entry.
type Adopted<M> = (std::rc::Weak<Mod<M>>, u32);

/// The system-mode JIT.
pub struct SysJit<E: Engine> {
    engine: E,
    cfg: SysJitConfig,
    dispatcher: Option<E::Module>,
    cache: Cache<E::Module>,
    /// SCTLR, TCR and MAIR of the last run: a change invalidates everything.
    common: Option<(u64, u64, u64)>,
    flushes: u64,
    /// RAM as seen by the engine: (start pa, address in `env.mem`, bytes).
    ram: Option<(u64, u32, u64)>,
    ram_key: Option<(u64, usize, usize)>,
    dirty: Vec<u64>,
    profile: Option<Profile>,
    /// Execution counters of the translated base blocks (with `cfg.profile`).
    counts: Option<crate::counts::BbCounts>,
    /// Clock of the next run ([`SysJit::set_time`]).
    time: Option<Clock>,
    /// Virtual addresses that no region contains
    /// ([`SysJit::set_stops`], introspection hook points).
    stops: std::collections::BTreeSet<u64>,
    /// WFE and YIELD left to the interpreter ([`SysJit::set_yields`]).
    yields: bool,
    /// Code for cores running in parallel ([`SysJit::set_parallel`]).
    parallel: bool,
    /// Set by another core to end the current run ([`SysJit::set_abort`]).
    abort: Option<std::sync::Arc<std::sync::atomic::AtomicBool>>,
    /// Steps of the current run the regions added to the shared clock.
    flushed: u64,
    /// The registry of the code shared with the other cores in parallel
    /// (ADR 0068), when the engine chains through the shared table (a module
    /// with its own table names table entries of this core).
    share: Option<std::sync::Arc<CodeShare>>,
    /// Modules published by other cores and instantiated here: id → (module,
    /// first table entry).
    adopted: HashMap<u32, Adopted<E::Module>>,
}

/// The guest clock for the regions (ADR 0026): instructions executed
/// by the machine and CNTVOFF. MRS of CNTPCT/CNTVCT in the regions gives the
/// same value as the interpreter.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Clock {
    pub steps: u64,
    pub cntvoff: u64,
    /// Several cores (ADR 0042): the counter is that of `steps / div`
    /// (1 = one core).
    pub div: u64,
    /// Cores in parallel: host address of the shared clock (a u64 the
    /// regions add their steps to atomically before reading it, so time never
    /// goes back from one core to the next), or 0. Used only if the engine
    /// reaches that address (`Engine::host_address`); otherwise MRS of the
    /// counter exits to the interpreter.
    pub shared: usize,
}

impl Clock {
    /// One core: the counter of `steps`.
    pub fn new(steps: u64, cntvoff: u64) -> Self {
        Clock { steps, cntvoff, div: 1, shared: 0 }
    }
}

/// The blocks' host: accesses through the MMU with the permissions of EL and the
/// system-mode rules; everything that is not a simple access
/// to RAM is a fault, and the interpreter redoes it. It also resolves missing
/// jump cache entries for the dispatcher.
struct SysHost<'a, M> {
    cache: &'a mut Cache<M>,
    mmu: &'a mut Mmu,
    phys: &'a mut dyn SysPhys,
    /// The SIMD/FP registers of the `Cpu` (for `vsync`).
    v: &'a [u128; 32],
    regs: TranslationRegs,
    el: u8,
    fl: u8,
    dispatch_half: u8,
    ram: Option<(u64, u32, u64)>,
}

impl<M> SysHost<'_, M> {
    /// LDTR/STTR are used by EL1 for long copies. The first slow access
    /// checked EL0 permissions in the current regime. Bring the two user
    /// TLB groups into that regime before filling them and let the rest
    /// of this very dispatch hit the generated Wasm path.
    fn enable_user_access(&mut self, mem: &mut [u8]) {
        if self.el == 1 && self.regs.sctlr & (sctlr::EE | sctlr::E0E) == 0 && !self.cache.utlb_ok() {
            self.cache.bind_tables(mem, 0);
            state::write_u32(mem, self.cache.at, off::UTLB, 1);
        }
    }

    /// Translation of a data access of `size` bytes (1, 2, 4, 8, or
    /// [`ZVA_BYTES`] for DC ZVA).
    /// Also returns whether the access was aligned.
    fn translate(&mut self, va: u64, size: u32, access: Access) -> Result<(u64, bool), Why> {
        // Half of a 16-byte access not aligned to 16 (`SIZE_PART_OF_MISALIGNED`):
        // the permissions and alignment are those of the whole access.
        let part = size & translate::SIZE_PART_OF_MISALIGNED != 0;
        // LDTR/STTR at EL1: the permissions of EL0.
        let el = if size & translate::SIZE_UNPRIV != 0 { 0 } else { self.el };
        let size = size & !(translate::SIZE_PART_OF_MISALIGNED | translate::SIZE_UNPRIV);
        let zva = size == ZVA_BYTES;
        let aligned = !zva && !part && va & (size as u64 - 1) == 0;
        // Like `SysMem::access`: big-endian not implemented, alignment
        // with SCTLR_EL1.A (not for DC ZVA). Crossing a page:
        // to the interpreter.
        let big = if self.el == 0 { sctlr::E0E } else { sctlr::EE };
        if self.regs.sctlr & big != 0
            || (!aligned && !zva && self.regs.sctlr & sctlr::A != 0)
            || (va & 0xfff) + size as u64 > 0x1000
        {
            return Err(Why::Cross);
        }
        let mut ram = RamOnly(&mut *self.phys);
        let mut bus = MmuBus::new(&mut *self.mmu, &mut ram);
        let pa = bus.translate(&self.regs, va, AccessReq { access, el, aligned }).map_err(|_| Why::Fault)?;
        Ok((pa, aligned))
    }

    /// Why a successful access to RAM at `va` (translated to `pa`) was not
    /// served by the software TLB of `el` (ADR 0060, measurements only).
    fn why(&self, mem: &[u8], va: u64, pa: u64, write: bool, aligned: bool, el: u8) -> Why {
        let Some((base, _, len)) = self.ram else { return Why::NoFill };
        let page = pa & !0xfff;
        if page < base || page + 0x1000 > base + len {
            return Why::NoFill;
        }
        if write && self.phys.is_watched(pa >> 12) {
            return Why::Watched;
        }
        if write && self.phys.write_trapped(pa >> 12) {
            return Why::Trapped;
        }
        if !aligned {
            return Why::Unaligned;
        }
        let vpage = va & !0xfff;
        let group = self.cache.group(el);
        let idx = bank_offset(group) + (area::tlb_slot(va) & (area::entries(el) as usize - 1)) * 16;
        let e = self.cache.at + area::tlb(el, write) as usize + idx;
        let tag = state::read_u64(mem, e, 0);
        let victim = self.cache.victims[(e - self.cache.at - area::TLB as usize) / 16];
        let e2 = self.cache.at + area::tlb2(el, write) as usize + idx;
        if tag == vpage || state::read_u64(mem, e2, 0) == vpage {
            Why::Present
        } else if tag == area::TLB_INVALID {
            if victim == vpage { Why::Flushed } else { Why::Cold }
        } else if (tag ^ vpage) & ((1 << 56) - 1) == 0 {
            Why::Tbi
        } else if victim == vpage {
            Why::PingPong
        } else {
            Why::Conflict
        }
    }

    /// Software TLB entries for the page of `va` (translated to `pa`):
    /// after a successful unaligned access (`aligned` false) the page is
    /// Normal and SCTLR_EL1.A is 0, and it is valid for unaligned ones too.
    fn fill(&mut self, mem: &mut [u8], va: u64, pa: u64, write: bool, aligned: bool, el: u8) -> bool {
        let Some((base, addr, len)) = self.ram else { return false };
        let page = pa & !0xfff;
        if page < base
            || page + 0x1000 > base + len
            || (write && (self.phys.is_watched(pa >> 12) || self.phys.write_trapped(pa >> 12)))
        {
            return false;
        }
        let host = addr as u64 + (page - base);
        let vpage = va & !0xfff;
        let group = self.cache.group(el);
        let idx = bank_offset(group) + (area::tlb_slot(va) & (area::entries(el) as usize - 1)) * 16;
        // A successful translated access has just populated (or hit)
        // the MMU slot for this VA. The recent cache checks its generation.
        // For an unknown size use the conservative full 1 GiB range.
        let shift = if self.regs.sctlr & sctlr::M == 0 {
            12
        } else {
            match self.mmu.tlb().cached_block_size(va) {
                Some(4096) => 12,
                Some(0x20_0000) => 21,
                _ => 30,
            }
        };
        let tables = [Some(area::tlb(el, write)), (!aligned).then(|| area::tlb_u(el, write))];
        let at = self.cache.at;
        for t in tables.into_iter().flatten() {
            let e = at + t as usize + idx;
            let old = state::read_u64(mem, e, 0);
            if old != area::TLB_INVALID && old != vpage {
                self.cache.victims[(e - at - area::TLB as usize) / 16] = old;
                // The aligned tables' second way keeps the entry pushed out
                // (ADR 0060), listed in the group of its own half.
                if t == area::tlb(el, write) {
                    let e2 = at + area::tlb2(el, write) as usize + idx;
                    mem.copy_within(e..e + 16, e2);
                    let old_shift = self.cache.data_index.shifts[(e - at - area::TLB as usize) / 16];
                    self.cache.data_index.insert(old, (e2 - at - area::TLB as usize) / 16, old_shift);
                    self.cache.groups[group + half(old) as usize]
                        .note(e2 as u32, (e2 - at - area::TLB as usize) / 16);
                }
            }
            self.cache.data_index.insert(vpage, (e - at - area::TLB as usize) / 16, shift);
            mem[e..e + 8].copy_from_slice(&vpage.to_le_bytes());
            mem[e + 8..e + 16].copy_from_slice(&host.wrapping_sub(vpage).to_le_bytes());
            self.cache.groups[group + half(va) as usize].note(e as u32, (e - at - area::TLB as usize) / 16);
        }
        self.cache.stats.tlb_fills += 1;
        true
    }

    /// Check both permissions and alignment before giving Wasm a write
    /// translation. ram_read services lazy RAM and never reads a device.
    /// No write, reservation change or compare occurs until the generated
    /// atomic instruction runs. The interpreter retains all fault paths.
    fn prepare_atomic(&mut self, mem: &mut [u8], va: u64, n: u32) -> Result<u64, ()> {
        if self.ram.is_none() || !matches!(n, 1 | 2 | 4 | 8) || va & (n as u64 - 1) != 0 {
            return Err(());
        }
        let (pa, true) = self.translate(va, n, Access::Read).map_err(|_| ())? else { return Err(()) };
        let (dst, true) = self.translate(va, n, Access::Write).map_err(|_| ())? else { return Err(()) };
        if pa != dst || !self.phys.ram_read(pa, &mut [0; 8][..n as usize]) {
            return Err(());
        }
        if !self.fill(mem, va, pa, false, true, self.el) || !self.fill(mem, va, pa, true, true, self.el) {
            return Err(());
        }
        Ok(0)
    }
}

impl<M> Host for SysHost<'_, M> {
    fn ld(&mut self, mem: &mut [u8], va: u64, size: u32) -> Result<u64, ()> {
        self.cache.stats.host_lds += 1;
        if size & translate::SIZE_RMW != 0 {
            return self.prepare_atomic(mem, va, size & !translate::SIZE_RMW);
        }
        let unpriv = size & translate::SIZE_UNPRIV != 0;
        if self.el == 0 || unpriv {
            self.cache.stats.ld_el0 += 1;
        }
        let (pa, aligned) = match self.translate(va, size, Access::Read) {
            Ok(t) => t,
            Err(w) => {
                self.cache.stats.ld_why[w as usize] += 1;
                return Err(());
            }
        };
        let size = size & !(translate::SIZE_PART_OF_MISALIGNED | translate::SIZE_UNPRIV);
        let mut b = [0u8; 8];
        if !self.phys.ram_read(pa, &mut b[..size as usize]) {
            self.cache.stats.ld_why[Why::Mmio as usize] += 1;
            return Err(());
        }
        if unpriv {
            self.enable_user_access(mem);
        }
        // Checked with the permissions of EL0: an entry of the EL0 tables,
        // if they belong to the current table bases (ADR 0041).
        let w = if !unpriv {
            let w = self.why(mem, va, pa, false, aligned, self.el);
            self.fill(mem, va, pa, false, aligned, self.el);
            w
        } else if self.cache.utlb_ok() && self.regs.sctlr & (sctlr::EE | sctlr::E0E) == 0 {
            let w = self.why(mem, va, pa, false, aligned, 0);
            self.fill(mem, va, pa, false, aligned, 0);
            w
        } else {
            Why::Unpriv
        };
        self.cache.stats.ld_why[w as usize] += 1;
        Ok(u64::from_le_bytes(b))
    }

    fn st(&mut self, mem: &mut [u8], va: u64, size: u32, value: u64) -> Result<bool, ()> {
        self.cache.stats.host_sts += 1;
        let unpriv = size & translate::SIZE_UNPRIV != 0;
        if self.el == 0 || unpriv {
            self.cache.stats.st_el0 += 1;
        }
        let (pa, aligned) = match self.translate(va, size, Access::Write) {
            Ok(t) => t,
            Err(w) => {
                self.cache.stats.st_why[w as usize] += 1;
                return Err(());
            }
        };
        let size = size & !(translate::SIZE_PART_OF_MISALIGNED | translate::SIZE_UNPRIV);
        if size == ZVA_BYTES {
            let r = self.phys.ram_write(pa, &[0u8; ZVA_BYTES as usize]).ok_or(());
            let w = if r.is_err() { Why::Mmio } else { Why::Zva };
            self.cache.stats.st_why[w as usize] += 1;
            // The DC ZVA succeeded: the page is Normal memory (Device faults),
            // so with SCTLR_EL1.A at 0 it is valid for unaligned stores too,
            // and the regions' DC ZVA may zero it directly (ADR 0060).
            if r == Ok(false) && self.regs.sctlr & sctlr::A == 0 {
                self.fill(mem, va, pa, true, false, self.el);
            }
            return r;
        }
        if unpriv {
            self.enable_user_access(mem);
        }
        let el = if unpriv { 0 } else { self.el };
        let w = if unpriv && !self.cache.utlb_ok() {
            Why::Unpriv
        } else {
            self.why(mem, va, pa, true, aligned, el)
        };
        match self.phys.ram_write(pa, &value.to_le_bytes()[..size as usize]) {
            None => {
                self.cache.stats.st_why[Why::Mmio as usize] += 1;
                Err(())
            }
            Some(true) => {
                self.cache.stats.st_why[Why::Watched as usize] += 1;
                Ok(true)
            }
            Some(false) => {
                self.cache.stats.st_why[w as usize] += 1;
                if !unpriv {
                    self.fill(mem, va, pa, true, aligned, self.el);
                } else if self.cache.utlb_ok() && self.regs.sctlr & (sctlr::EE | sctlr::E0E) == 0 {
                    self.fill(mem, va, pa, true, aligned, 0);
                }
                Ok(false)
            }
        }
    }

    fn vsync(&mut self, mem: &mut [u8], state: u32) {
        state::vsync_in(mem, state as usize, self.v);
    }

    /// Missing jump cache entry for the `pc` of `JitState`: if the
    /// block already exists (compiled, for the current physical page), writes it
    /// with the current context.
    fn resolve(&mut self, mem: &mut [u8]) -> bool {
        let at = self.cache.at;
        let pc = state::read_u64(mem, at, off::PC);
        let ctx = state::read_u32(mem, at, off::CTX);
        // No jump entry for the other half can match this context.
        // Leave PC intact and let run select the proper context before
        // looking up or installing a target there.
        if half(pc) != self.dispatch_half {
            return false;
        }
        self.cache.stats.resolves += 1;
        // Counted like the lookup of `SysJit::run` that follows a miss: the
        // dispatcher returns at once and the run takes this outcome.
        match self.cache.lookup(pc, self.fl, ctx, &self.regs, self.el, self.mmu, self.phys) {
            Look::Hot(w) => {
                self.cache.stats.resolve_hits += 1;
                self.cache.install_jc(mem, pc, ctx, w);
                true
            }
            look => {
                self.cache.missed = Some((pc, ctx, look));
                false
            }
        }
    }
}

impl<E: Engine> SysJit<E> {
    pub fn new(mut engine: E, cfg: SysJitConfig) -> Self {
        assert!(cfg.state_addr.is_multiple_of(16), "JitState must be aligned to 16 bytes");
        assert!(cfg.batch >= 1);
        engine.reserve(cfg.state_addr as usize + area::SIZE as usize);
        engine.runtime(&translate::runtime(cfg.memory)).expect("JIT runtime rejected by the engine");
        let mut j = SysJit {
            engine,
            cfg,
            dispatcher: None,
            cache: Cache::new(cfg.hot_threshold, cfg.state_addr as usize),
            common: None,
            flushes: 0,
            ram: None,
            ram_key: None,
            dirty: Vec::new(),
            time: None,
            stops: std::collections::BTreeSet::new(),
            yields: false,
            parallel: false,
            abort: None,
            flushed: 0,
            share: None,
            adopted: HashMap::new(),
            profile: cfg.profile.then(|| {
                crate::helper::profile(true);
                Profile::default()
            }),
            counts: None,
        };
        if cfg.profile {
            j.counts = Some(crate::counts::BbCounts::new(&mut j.engine));
        }
        j.init_area();
        j
    }

    /// Virtual addresses (of any space) that the regions do not
    /// contain: a block ends before, and a region does not start there.
    /// So the instruction at that address is always executed by the interpreter,
    /// which checks the introspection hook points there (ADR 0027).
    /// The result of the execution does not change. If the set changes
    /// all blocks (even the waiting ones) and the jump cache entries are
    /// forgotten (new epoch); the table entries stay
    /// occupied until the next reset, without touching the engine.
    pub fn set_stops(&mut self, stops: &[u64]) {
        let new: std::collections::BTreeSet<u64> = stops.iter().copied().collect();
        if new == self.stops {
            return;
        }
        self.stops = new;
        self.forget_blocks();
    }

    /// With `on`, regions never contain WFE or YIELD: the interpreter
    /// executes them and reports `SysEvent::Yield`, which ends a core's turn
    /// on a machine with several cores (ADR 0042). Without it (one core) they
    /// are NOPs inside the regions. A change forgets every block, like
    /// [`SysJit::set_stops`].
    pub fn set_yields(&mut self, on: bool) {
        if on != self.yields {
            self.yields = on;
            self.forget_blocks();
        }
    }

    /// Code for a core that runs in parallel with others on shared memory
    /// (ADR 0042): DMB/DSB/ISB become `atomic.fence`, LDAR/STLR atomic
    /// accesses, the exclusive loads are followed by a fence and the
    /// store-exclusives are left to the interpreter (an atomic
    /// compare-and-exchange). A change forgets every block.
    pub fn set_parallel(&mut self, on: bool) {
        if on != self.parallel {
            self.parallel = on;
            self.forget_blocks();
        }
    }

    /// The registry of the code shared by the cores in parallel (ADR 0068),
    /// or `None` (one core, or the cores in turns). Ignored unless the engine
    /// chains through the shared table and can share its modules: the
    /// regions this JIT compiles from now on are offered to the others, and
    /// a region another core offers is instantiated from its module instead
    /// of compiled. Only *who compiles* changes: a region is taken only with
    /// the same key, instructions and settings, i.e. the same bytes.
    pub fn set_share(&mut self, share: Option<std::sync::Arc<CodeShare>>) {
        // Counted code names this JIT's counters: never shared.
        self.share = share.filter(|_| self.engine.shared_table() && self.counts.is_none());
    }

    /// The JIT's settings that the code of a region depends on besides its
    /// key and instructions (ADR 0068): memory import, names, yields,
    /// parallel.
    fn share_tag(&self) -> u64 {
        let m = self.cfg.memory;
        (m.min as u64) << 32
            | (m.shared_max.map_or(0, |x| x as u64 + 1) & 0x1fff_ffff) << 3
            | (self.cfg.names as u64)
            | (self.yields as u64) << 1
            | (self.parallel as u64) << 2
    }

    /// The region of `key` with `words` from a module another core published
    /// (ADR 0068): its entries, recorded as if compiled here. `None` if no
    /// core offers it, its module did not reach this engine yet, or there is
    /// no free table chunk (the caller compiles it as usual).
    fn adopt(&mut self, key: Key, pa: u64, words: &[u32], block: &Region) -> Option<Entries<E::Module>> {
        let share = self.share.as_ref()?;
        let per = self.cfg.batch as u32;
        let f = share.lookup(self.share_tag(), key.0, key.1, words)?;
        if f.count > per || f.index >= f.count {
            return None;
        }
        let have = self.adopted.get(&f.id).and_then(|(w, base)| w.upgrade().map(|m| (m, *base)));
        let (module, base) = match have {
            Some(x) => x,
            None => {
                let chunk = self.alloc_chunk()?;
                let Some(m) = self.engine.adopt(f.id, f.count) else {
                    self.cache.free_chunks.push(chunk);
                    return None;
                };
                let base = chunk * per;
                self.engine.place(&m, f.count, base);
                let module = Rc::new(Mod { _m: m, used: Cell::new(false), published: None });
                self.cache.modules.push((Rc::downgrade(&module), chunk));
                self.cache.stats.adopted_modules += 1;
                self.cache.since_sweep += 1;
                self.adopted.insert(f.id, (Rc::downgrade(&module), base));
                if self.cache.since_sweep >= SWEEP_MODULES {
                    self.refresh_marks();
                }
                (module, base)
            }
        };
        let es = entries_of(block, &module, base + f.index);
        self.cache.stats.adopted += 1;
        self.cache.compiled.insert((key, words.to_vec()), es.clone());
        self.cache.record_entries(key, pa, &es);
        Some(es)
    }

    /// A flag another core sets to end this core's run at the next region
    /// boundary (with the limit at zero, [`SysJit::limit_addr`]). Cleared by
    /// the owner before every run.
    pub fn set_abort(&mut self, flag: std::sync::Arc<std::sync::atomic::AtomicBool>) {
        self.abort = Some(flag);
    }

    /// Host address of the step limit in `JitState` (an aligned u64): another
    /// core writes zero there to stop the dispatcher at the next block.
    pub fn limit_addr(&mut self) -> usize {
        let at = self.cache.at + off::LIMIT as usize;
        self.engine.memory()[at..].as_mut_ptr().addr()
    }

    /// Forgets the software TLB's write entries: another core now has
    /// translated code on a page this core may write directly (ADR 0042).
    pub fn flush_writes(&mut self) {
        self.flush_tlb(true);
    }

    /// Forgets all blocks (even the waiting ones) and the jump cache
    /// entries (new epoch).
    fn forget_blocks(&mut self) {
        let c = &mut self.cache;
        c.blocks.clear();
        c.front.fill(FrontSlot::EMPTY);
        c.pages.clear();
        c.compiled.clear();
        c.pending.clear();
        c.pending_hits = 0;
        self.new_epoch();
    }

    pub fn engine(&mut self) -> &mut E {
        &mut self.engine
    }

    pub fn stats(&self) -> SysJitStats {
        SysJitStats { map_entries: self.cache.blocks.len() as u64, ..self.cache.stats }
    }

    /// The starts of the regions compiled and still alive (ADR 0063): the
    /// lookup keys (`pc`, region parameters) of the code that became hot,
    /// sorted. The entries inside the regions are not included: seeded, they
    /// would become region starts of their own.
    pub fn hot_starts(&self) -> Vec<(u64, u8)> {
        let mut keys: Vec<(u64, u8)> = self.cache.compiled.keys().map(|(k, _)| *k).collect();
        keys.sort_unstable();
        keys.dedup();
        keys
    }

    /// Makes `keys` hot at once (ADR 0063): the next lookup of each
    /// translates its region instead of counting entries up to the
    /// threshold. Only *when* a region is compiled changes, never what it
    /// does: it is translated from the guest's memory at that point as
    /// usual, and a key never entered again costs only its map entry.
    pub fn seed_hot(&mut self, keys: &[(u64, u8)]) {
        self.cache.seed(keys);
    }

    /// With `cfg.profile`: counts the class of the instruction that the interpreter
    /// is about to execute at `cpu.pc` (read with a fetch translation,
    /// without effects on RAM; a fetch that fails is not counted).
    pub fn profile_step(&mut self, cpu: &Cpu, mmu: &mut Mmu, phys: &mut dyn SysPhys) {
        let Some(p) = &mut self.profile else { return };
        let regs = translation_regs(cpu);
        let el = cpu.sys.el;
        let pa = {
            let mut ram = RamOnly(phys);
            let mut bus = MmuBus::new(mmu, &mut ram);
            bus.translate(&regs, cpu.pc, AccessReq { access: Access::Fetch, el, aligned: true })
        };
        let mut w = [0u8; 4];
        if let Ok(pa) = pa
            && phys.ram_read(pa, &mut w)
        {
            let w = u32::from_le_bytes(w);
            p.note(w, Some(target(cpu, self.yields, self.parallel)));
            if let Some(r) = crate::profile::fp_reason(w, cpu, None) {
                p.note_fp(w, r);
            }
        }
    }

    /// The clock for the next [`run`](Self::run) (valid only for that one):
    /// without it, MRS of CNTPCT/CNTVCT in the regions exits to the interpreter.
    pub fn set_time(&mut self, c: Clock) {
        self.time = Some(c);
    }

    /// Interpreter instructions per class, if `cfg.profile`.
    pub fn profile(&self) -> Option<&Profile> {
        self.profile.as_ref()
    }

    /// With `cfg.profile`: the instructions the regions executed, by how
    /// their code runs and by class (the `n` largest), and the `hot` base
    /// blocks that executed the most ([`crate::counts`]).
    pub fn path_report(&mut self, n: usize, hot: usize) -> Option<String> {
        let k = self.counts.as_mut()?;
        k.harvest(&mut self.engine);
        Some(k.report(n, hot, self.cache.stats.jit_steps))
    }

    /// Empty jump cache and empty software TLB.
    fn init_area(&mut self) {
        let at = self.cache.at;
        let ptr = self.engine.memory()[at..].as_ptr();
        self.cache.wasm_at = self.engine.host_address(ptr, area::SIZE as usize).unwrap_or(at as u32);
        let m = self.engine.memory();
        m[at..at + area::SIZE as usize].fill(0);
        for i in 0..(area::TLB_TABLES * area::TLB_ENTRIES) as usize {
            let e = at + area::TLB as usize + i * 16;
            m[e..e + 8].copy_from_slice(&area::TLB_INVALID.to_le_bytes());
        }
        self.cache.user_alt = false;
        state::write_u32(m, at, area::USER_BASE, self.cache.wasm_at);
        self.cache.kernel_alt = false;
        state::write_u32(m, at, area::KERNEL_BASE, self.cache.wasm_at);
        for g in &mut self.cache.groups {
            *g = TlbGroup::default();
        }
        self.cache.victims.fill(area::TLB_INVALID);
        self.cache.stats.tlb_flushes += 1;
    }

    /// Flushes the software TLB (only the write tables if `writes_only`).
    fn flush_tlb(&mut self, writes_only: bool) {
        for g in 0..self.cache.groups.len() {
            self.flush_group(g, writes_only);
        }
        self.cache.stats.tlb_flushes += 1;
    }

    fn flush_group(&mut self, g: usize, writes_only: bool) -> u64 {
        self.cache.flush_group(self.engine.memory(), g, writes_only)
    }

    /// Invalidate data at the mapping granularity. Instruction fetches
    /// still use the conservative range, once per range in the sorted list.
    fn invalidate_pages(&mut self, pages: &[u64]) {
        self.cache.inval_gen = self.cache.inval_gen.wrapping_add(1);
        if self.cache.inval_gen == 0 {
            self.new_epoch();
        }
        let at = self.cache.at;
        let m = self.engine.memory();
        let mut last = None;
        for &page in pages {
            let c = &mut self.cache;
            c.data_index.invalidate(page, m, at + area::TLB as usize, &mut c.victims, &mut c.stats);
            let range = page & RANGE;
            if last != Some(range) {
                c.jump_index.invalidate(range, m, at + area::JC as usize);
                last = Some(range);
            }
        }
    }

    /// New epoch: the jump cache entries are no longer valid.
    fn new_epoch(&mut self) {
        self.cache.ids.clear();
        self.cache.last_ctx = [None; 4];
        self.cache.stats.epochs += 1;
        if self.cache.next_id >= (1 << (32 - CTX_SHIFT)) - 1024 {
            let at = self.cache.at + area::JC as usize;
            self.engine.memory()[at..at + area::JC_ENTRIES as usize * 16].fill(0);
            for entry in self.cache.blocks.values_mut() {
                entry.memo = None;
            }
            self.cache.one.fill((0, 0, 0));
            self.cache.next_id = 0;
        }
    }

    /// Discards the blocks of the written pages.
    fn drain(&mut self, phys: &mut dyn SysPhys) {
        phys.take_code_dirty(&mut self.dirty);
        if self.dirty.is_empty() {
            return;
        }
        let mut any = false;
        let c = &mut self.cache;
        for &page in &self.dirty {
            c.pending.retain(|p| p.pa >> 12 != page);
            if let Some(keys) = c.pages.remove(&page) {
                for k in keys {
                    if let Some(e) = c.blocks.get_mut(&k) {
                        e.variants.retain(|v| v.pa >> 12 != page);
                        e.hot = None;
                    }
                }
                c.stats.invalidated_pages += 1;
                any = true;
            }
        }
        self.dirty.clear();
        if any {
            self.cache.stats.epochs_code += 1;
            self.new_epoch();
        }
    }

    /// The translation regime of this run (ADR 0036). SCTLR, TCR or MAIR
    /// changed, or a TLBI: new epoch and empty software TLB. The table bases
    /// (TTBR0 and TTBR1 without the ASID) only select, per half of the
    /// address space, the context numbers ([`Cache::ctx`]) and the TLB
    /// entries that are valid: the TLB groups of the current EL filled
    /// with another base are emptied. The ASID does not change what a walk
    /// from the same tables gives; like the MMU's TLB, entries become stale
    /// only if the guest changes the tables without a TLBI.
    fn sync_regime(&mut self, cpu: &Cpu, mmu: &Mmu) {
        let r = translation_regs(cpu);
        let f = mmu.tlb().flushes();
        let common = (r.sctlr, r.tcr, r.mair);
        if self.common == Some(common) && self.flushes != f {
            // Only complete logs of known page and ASID operations are
            // eligible. A global invalidation or a lost record retires all
            // contexts and software TLB banks below.
            let granule_4k = r.tcr >> 14 & 3 == 0 && r.tcr >> 30 & 3 == 0b10;
            // Consecutive TLBIs for pages in one mapping are common.
            // Keep the first page inline. Allocate only when a
            // different page actually appears in the invalidation log.
            let mut first = None;
            let mut pages = Vec::new();
            let mut asids = Vec::new();
            if granule_4k
                && self.cache.next_id < (1 << (32 - CTX_SHIFT)) - 1024
                && let Some(mut log) = mmu.tlb().invalidations_since(self.flushes)
                && log.all(|invalidation| match invalidation {
                    Inval::Va(va) => {
                        let page = va & DataIndex::PAGE;
                        if *first.get_or_insert(page) != page {
                            pages.push(page);
                        }
                        true
                    }
                    Inval::Asid(asid) => {
                        asids.push(if r.tcr & tcr::AS == 0 { asid & 0xff } else { asid });
                        true
                    }
                    Inval::All => false,
                })
            {
                if !asids.is_empty() {
                    self.cache.invalidate_asids(&asids);
                    // Data banks can have served several ASIDs and retain
                    // the original full invalidation for ASIDE1.
                    self.flush_tlb(false);
                }
                if let Some(page) = first {
                    if pages.is_empty() {
                        self.invalidate_pages(&[page]);
                    } else {
                        pages.push(page);
                        pages.sort_unstable();
                        pages.dedup();
                        self.invalidate_pages(&pages);
                    }
                }
                self.cache.stats.tlbi_partial += 1;
                self.flushes = f;
            }
        }
        if self.common != Some(common) || self.flushes != f {
            if self.common != Some(common) {
                self.cache.stats.epochs_regs += 1;
            } else {
                self.cache.stats.epochs_tlbi += 1;
            }
            self.common = Some(common);
            self.flushes = f;
            self.new_epoch();
            self.flush_tlb(false);
        }
        self.sync_bases(cpu, &r);
    }

    /// The table bases of the regime `r` (part of [`sync_regime`](Self::sync_regime),
    /// alone after a region's MSR TTBR: nothing else can have changed within
    /// the run).
    fn sync_bases(&mut self, cpu: &Cpu, r: &TranslationRegs) {
        self.cache.select_asid(r);
        let (lo, hi) = (r.ttbr0 & !TTBR_ASID, r.ttbr1 & !TTBR_ASID);
        if (lo, hi) != (self.cache.lo, self.cache.hi) {
            self.cache.stats.base_switches += 1;
            self.cache.lo = lo;
            self.cache.hi = hi;
            // A kernel copy may use a retained EL0 bank on its first
            // instruction. Select only on a complete match. A new root
            // still needs a successful EL0 walk before binding any bank.
            if cpu.sys.el == 1 && !self.cache.utlb_ok() {
                let other = self.cache.group(0) ^ 4;
                if self.cache.groups[other].key == Some(lo) && self.cache.groups[other + 1].key == Some(hi) {
                    self.cache.user_alt = !self.cache.user_alt;
                    state::write_u32(
                        self.engine.memory(),
                        self.cache.at,
                        area::USER_BASE,
                        self.cache.wasm_at + bank_offset(other) as u32,
                    );
                }
            }
        }
        let el = cpu.sys.el.min(1) as usize;
        let g = self.cache.group(el as u8);
        if self.cache.groups[g].key != Some(lo) || self.cache.groups[g + 1].key != Some(hi) {
            self.cache.bind_tables(self.engine.memory(), el);
        }
    }

    /// RAM as seen by the engine (recomputed if it changes).
    fn sync_ram(&mut self, phys: &mut dyn SysPhys) {
        let Some((base, ptr, len)) = phys.ram_region() else {
            self.ram = None;
            return;
        };
        let key = (base, ptr as usize, len);
        if self.ram_key != Some(key) {
            self.ram_key = Some(key);
            self.ram = self.engine.host_address(ptr, len).map(|a| (base, a, len as u64));
        }
    }

    /// Executes translated blocks for at most `budget` steps (see the module
    /// contract).
    pub fn run(&mut self, cpu: &mut Cpu, mmu: &mut Mmu, phys: &mut dyn SysPhys, budget: u64) -> SysRun {
        self.cache.stats.calls += 1;
        self.drain(phys);
        let sys = target(cpu, self.yields, self.parallel);
        let (el, fl) = (sys.el, flags(sys));
        let time = self.time.take();
        self.cache.missed = None;
        // The cold path cannot execute cached code or touch the JIT TLB.
        // Leave the regime and RAM refresh until a lookup may use them.
        // The interpreter fetches through the live MMU on every cold run.
        if budget != 0
            && !self.abort.as_ref().is_some_and(|a| a.load(std::sync::atomic::Ordering::Relaxed))
            && self.cache.still_cold((cpu.pc, fl))
        {
            self.cache.stats.run_cold += 1;
            return SysRun { steps: 0, next: Next::Cold, flushed: core::mem::take(&mut self.flushed) };
        }
        self.sync_regime(cpu, mmu);
        self.sync_ram(phys);
        let mut regs = translation_regs(cpu);
        let at = self.cache.at;
        let mut done = 0u64;
        let mut in_jit = false;
        let mut switched = false;
        let mut pc = cpu.pc;
        let next = loop {
            if done >= budget
                || self.abort.as_ref().is_some_and(|a| a.load(std::sync::atomic::Ordering::Relaxed))
            {
                break Next::Jit;
            }
            // The dispatcher stopped at a resolve that found no region: its
            // lookup's outcome (no jump cache entry for `pc`).
            let after_switch = core::mem::take(&mut switched);
            let ctx = self.cache.ctx(fl, pc);
            let missed = self.cache.missed.take().filter(|m| m.0 == pc && m.1 == ctx).map(|m| m.2);
            // A valid jump cache entry for `pc` names the region the lookup
            // would find (same guarantee the dispatcher relies on): no
            // lookup, no fetch translation.
            if missed.is_none() && self.dispatcher.is_some() {
                if let Some(max) = self.cache.probe_jc(self.engine.memory(), pc, ctx) {
                    if max as u64 > budget - done {
                        break Next::One;
                    }
                    let m = self.engine.memory();
                    if !in_jit {
                        JitState::enter(m, at, cpu, ctx, budget - done);
                        in_jit = true;
                    } else {
                        state::write_u64(m, at, off::STEPS, 0);
                        state::write_u64(m, at, off::LIMIT, budget - done);
                        state::write_u32(m, at, off::CTX, ctx);
                        state::write_u32(m, at, off::EXIT_DETAIL, 0);
                    }
                    self.cache.stats.jc_probes += 1;
                    self.cache.stats.regime_probes += after_switch as u64;
                    match self.dispatch(cpu, mmu, phys, &regs, el, fl, time, done, &mut pc) {
                        (steps, Flow::Go) => {
                            done += steps;
                            continue;
                        }
                        (steps, Flow::Regime) => {
                            done += steps;
                            regs = self.switch_regime(cpu);
                            switched = true;
                            continue;
                        }
                        (steps, Flow::End(n)) => {
                            done += steps;
                            break n;
                        }
                    }
                }
            }
            let look = match missed {
                Some(l) => l,
                None => self.cache.lookup(pc, fl, ctx, &regs, el, mmu, phys),
            };
            let w = match look {
                Look::Hot(w) => w,
                Look::One => break Next::One,
                Look::Cold => break Next::Cold,
                Look::Translate(pa) => {
                    // Compiling may reset the engine and its
                    // memory: first the state goes back into the Cpu.
                    if in_jit {
                        JitState::leave(self.engine.memory(), at, cpu);
                        in_jit = false;
                    }
                    match self.install(pc, fl, sys, pa, phys) {
                        Ok(c) => jc_word(&c),
                        Err(n) => {
                            if n == Next::Cold {
                                self.cache.stats.look_wait += 1;
                            }
                            break n;
                        }
                    }
                }
            };
            if (w & 0xff) as u64 > budget - done {
                break Next::One;
            }
            if self.dispatcher.is_none() {
                if in_jit {
                    JitState::leave(self.engine.memory(), at, cpu);
                    in_jit = false;
                }
                self.compile_dispatcher();
            }
            // The epoch may have changed (compilation, reset).
            let ctx = self.cache.ctx(fl, pc);
            let m = self.engine.memory();
            self.cache.install_jc(m, pc, ctx, w);
            if !in_jit {
                JitState::enter(m, at, cpu, ctx, budget - done);
                in_jit = true;
            } else {
                state::write_u64(m, at, off::STEPS, 0);
                state::write_u64(m, at, off::LIMIT, budget - done);
                state::write_u32(m, at, off::CTX, ctx);
                state::write_u32(m, at, off::EXIT_DETAIL, 0);
            }
            match self.dispatch(cpu, mmu, phys, &regs, el, fl, time, done, &mut pc) {
                (steps, Flow::Go) => done += steps,
                (steps, Flow::Regime) => {
                    done += steps;
                    regs = self.switch_regime(cpu);
                    switched = true;
                }
                (steps, Flow::End(n)) => {
                    done += steps;
                    break n;
                }
            }
        };
        if in_jit {
            JitState::leave(self.engine.memory(), at, cpu);
        }
        match next {
            Next::Cold => self.cache.stats.run_cold += 1,
            Next::One => self.cache.stats.run_one += 1,
            Next::Jit => {}
        }
        SysRun { steps: done, next, flushed: core::mem::take(&mut self.flushed) }
    }

    /// After a region's MSR TTBR0/TTBR1 (YIELD without unmasked
    /// interrupts, ADR 0041): the run goes on in the new regime instead of
    /// returning to the machine. Nothing about interrupts changed; the table
    /// bases go from `JitState` into the `Cpu` (the rest stays in
    /// `JitState`) and the contexts and TLB groups follow them, as at the start
    /// of a run. Returns the new translation registers.
    fn switch_regime(&mut self, cpu: &mut Cpu) -> TranslationRegs {
        let m = self.engine.memory();
        cpu.sys.ttbr0_el1 = state::read_u64(m, self.cache.at, off::TTBR0);
        cpu.sys.ttbr1_el1 = state::read_u64(m, self.cache.at, off::TTBR1);
        self.cache.stats.regime_switches += 1;
        let r = translation_regs(cpu);
        self.sync_bases(cpu, &r);
        r
    }

    /// Runs the dispatcher from `pc` (the jump cache entry and `JitState` are
    /// ready): the steps it executed and whether the run goes on.
    #[allow(clippy::too_many_arguments)]
    fn dispatch(
        &mut self,
        cpu: &mut Cpu,
        mmu: &mut Mmu,
        phys: &mut dyn SysPhys,
        regs: &TranslationRegs,
        el: u8,
        fl: u8,
        time: Option<Clock>,
        done: u64,
        pc: &mut u64,
    ) -> (u64, Flow) {
        let at = self.cache.at;
        let utlb = el == 1 && regs.sctlr & (sctlr::EE | sctlr::E0E) == 0 && self.cache.utlb_ok();
        let m = self.engine.memory();
        // LDTR/STTR at EL1 through the EL0 tables (ADR 0041).
        state::write_u32(m, at, off::UTLB, utlb as u32);
        // Clock: `steps` of JitState restarts from 0 on every run.
        let shared = match time {
            Some(c) if c.shared != 0 => self.engine.host_address(c.shared as *const u8, 8),
            _ => None,
        };
        let m = self.engine.memory();
        match (time, shared) {
            (Some(c), Some(addr)) => {
                state::write_u64(m, at, off::TIME_BASE, u64::from(addr));
                state::write_u64(m, at, off::CNTVOFF, c.cntvoff);
                state::write_u64(m, at, area::TIME_DIV, c.div.max(1));
                state::write_u64(m, at, area::TIME_FLUSHED, 0);
                state::write_u32(m, at, off::TIME_OK, 2);
            }
            (Some(c), None) if c.shared == 0 => {
                state::write_u64(m, at, off::TIME_BASE, c.steps + done);
                state::write_u64(m, at, off::CNTVOFF, c.cntvoff);
                state::write_u64(m, at, area::TIME_DIV, c.div.max(1));
                state::write_u32(m, at, off::TIME_OK, 1);
            }
            _ => state::write_u32(m, at, off::TIME_OK, 0),
        }
        let code = {
            let v = &cpu.v;
            let mut host = SysHost {
                cache: &mut self.cache,
                mmu,
                phys,
                v,
                regs: *regs,
                el,
                fl,
                dispatch_half: half(*pc),
                ram: self.ram,
            };
            let d = self.dispatcher.as_ref().expect("dispatcher compiled");
            self.engine.run(d, 0, self.cfg.state_addr, &mut host)
        };
        self.cache.stats.runs += 1;
        let m = self.engine.memory();
        if self.cfg.names {
            self.cache.stats.dispatches += state::read_u64(m, at, off::DISPATCHES);
            state::write_u64(m, at, off::DISPATCHES, 0);
            self.cache.stats.chains += state::read_u64(m, at, area::CHAINS);
            state::write_u64(m, at, area::CHAINS, 0);
            self.cache.stats.chain_calls += state::read_u64(m, at, area::CHAIN_CALLS);
            state::write_u64(m, at, area::CHAIN_CALLS, 0);
            for (k, e) in self.cache.stats.exits.iter_mut().enumerate() {
                let o = area::EXITS + 8 * k as u32;
                *e += state::read_u64(m, at, o);
                state::write_u64(m, at, o, 0);
            }
        }
        let steps = state::read_u64(m, at, off::STEPS);
        *pc = state::read_u64(m, at, off::PC);
        self.cache.stats.jit_steps += steps;
        if shared.is_some() {
            self.flushed += state::read_u64(m, at, area::TIME_FLUSHED);
        }
        let next = match code {
            NEXT => Flow::Go,
            STOP => {
                self.cache.stats.stops += 1;
                self.drain(phys);
                Flow::Go
            }
            FAULT => {
                self.cache.stats.faults += 1;
                Flow::End(Next::One)
            }
            SVC => {
                self.cache.stats.svcs += 1;
                Flow::End(Next::One)
            }
            YIELD => {
                self.cache.stats.yields += 1;
                // MSR TTBR0/TTBR1 (`exit_detail` = 3): the run goes on in the
                // new regime. Otherwise interrupts were unmasked, and the
                // caller decides (`jit_budget`).
                if state::read_u32(m, at, off::EXIT_DETAIL) == state::DETAIL_REGIME {
                    Flow::Regime
                } else if self.parallel
                    && cpu.sys.serror_pending.is_none()
                    && let Some(c) = time
                    && c.shared != 0
                    && phys.interrupts_quiet(c.div, done.saturating_add(state::read_u64(m, at, off::LIMIT)))
                {
                    // Preserve the live register file and remaining budget.
                    // The dispatch loop still checks abort before re-entry.
                    Flow::Go
                } else {
                    Flow::End(Next::Jit)
                }
            }
            other => panic!("unknown dispatcher exit code: {other}"),
        };
        (steps, next)
    }

    /// Reads and translates the block of `pc` at the physical page of `pa`;
    /// compiles it immediately or puts it among the waiting ones (`Err(Cold)`).
    /// `Err(One)`: the first instruction is not translated.
    fn install(
        &mut self,
        pc: u64,
        fl: u8,
        sys: SysTarget,
        pa: u64,
        phys: &mut dyn SysPhys,
    ) -> Result<Rc<Compiled<E::Module>>, Next> {
        let key = (pc, fl);
        if self.cache.pending.iter().any(|p| p.key == key && p.pa == pa) {
            self.cache.pending_hits += 1;
            if self.cache.pending_hits < self.cfg.batch {
                return Err(Next::Cold);
            }
            self.compile_pending();
            return self.compiled_block(key, pa);
        }
        let stops = &self.stops;
        let found = translate::discover(pc, Some(sys), MAX_REGION, |a| {
            if stops.contains(&a)
                || (cfg!(target_arch = "wasm32") && sys.parallel && sys.el == 0 && display_boundary(a))
            {
                return None;
            }
            let mut w = [0u8; 4];
            phys.ram_read(pa.wrapping_add(a.wrapping_sub(pc)), &mut w).then(|| u32::from_le_bytes(w))
        });
        let page = pa >> 12;
        let was_watched = phys.is_watched(page);
        let Some((block, words)) = found.filter(|_| phys.watch_code(page)) else {
            self.cache.record(key, pa, None);
            return Err(Next::One);
        };
        if !was_watched {
            // No direct writes to a page that now has blocks.
            self.flush_tlb(true);
            if !phys.watch_ready(page) {
                // Other cores may still write it directly (ADR 0042): read it
                // again once they no longer can.
                return Err(Next::Cold);
            }
        }
        if let Some(es) = self.cache.compiled.get(&(key, words.clone())) {
            let es = es.clone();
            self.cache.stats.reused += 1;
            self.cache.record_entries(key, pa, &es);
            return Ok(es[0].1.clone());
        }
        if let Some(es) = self.adopt(key, pa, &words, &block) {
            return Ok(es[0].1.clone());
        }
        self.cache.pending.push(Pending { key, pa, words, block });
        if self.cache.pending.len() < self.cfg.batch {
            // The waiting blocks stay watched: a write removes them
            // from `pending` (`drain`).
            self.cache.pages.entry(page).or_default().push(key);
            return Err(Next::Cold);
        }
        self.compile_pending();
        self.compiled_block(key, pa)
    }

    fn compiled_block(&self, key: Key, pa: u64) -> Result<Rc<Compiled<E::Module>>, Next> {
        self.cache
            .blocks
            .get(&key)
            .and_then(|e| e.variants.iter().find(|v| v.pa == pa))
            .and_then(|v| v.block.clone())
            .ok_or(Next::Cold)
    }

    /// Compiles the waiting blocks into one module.
    fn compile_pending(&mut self) {
        self.cache.pending_hits = 0;
        if self.share.is_some() {
            // Another core may have published some of them meanwhile (ADR
            // 0068): taken from its module, not compiled again.
            let pending = std::mem::take(&mut self.cache.pending);
            for p in pending {
                if self.adopt(p.key, p.pa, &p.words, &p.block).is_none() {
                    self.cache.pending.push(p);
                }
            }
        }
        let n = self.cache.pending.len() as u32;
        if n == 0 {
            return;
        }
        assert!(n as usize <= self.cfg.batch, "a module has at most `batch` regions");
        let blocks: Vec<Region> = self.cache.pending.iter().map(|p| p.block.clone()).collect();
        let per = self.cfg.batch as u32;
        // The regions chain within the module (ADR 0049): its code names its
        // table entries, so the chunk comes first.
        let (memory, names) = (self.cfg.memory, self.cfg.names);
        let shared = self.engine.shared_table();
        let counts: Option<Vec<Vec<u32>>> =
            self.counts.as_mut().map(|c| blocks.iter().map(|b| c.slots(b)).collect());
        let generate = |chunk: u32| {
            let c = if shared { Chaining::SharedArgs } else { Chaining::Own(chunk * per) };
            translate::module_counted(&blocks, memory, names, Some(c), counts.as_deref())
        };
        // Table full or engine full (the browser's code budget, wasmtime's
        // instances per store): first the modules not entered since the last
        // eviction go (ADR 0041), then, if that is not enough, everything.
        let mut chunk = self.alloc_chunk();
        if chunk.is_none() && self.evict() {
            chunk = self.alloc_chunk();
        }
        let mut wasm = chunk.map(generate).unwrap_or_default();
        let mut compiled = chunk.and_then(|_| self.engine.compile(&wasm).ok());
        if chunk.is_some() && compiled.is_none() && self.evict() {
            compiled = self.engine.compile(&wasm).ok();
        }
        let (module, chunk) = match (compiled, chunk) {
            (Some(m), Some(k)) => (m, k),
            _ => {
                self.reset();
                let k = self.alloc_chunk().expect("an empty table has chunks");
                wasm = generate(k);
                match self.engine.compile(&wasm) {
                    Ok(m) => (m, k),
                    Err(e) => panic!("JIT module of {} bytes rejected by the engine: {e}", wasm.len()),
                }
            }
        };
        self.cache.stats.wasm_bytes += wasm.len() as u64;
        let base = chunk * per;
        self.engine.place(&module, n, base);
        self.cache.stats.modules += 1;
        // Marked when one of its regions is looked up (not the first entry,
        // which follows the compilation).
        let mut published = None;
        if let Some(share) = &self.share
            && shared
        {
            let id = crate::share::next_id();
            if self.engine.share(&module, id) {
                let tag = self.share_tag();
                let regions: Vec<(u64, u64, u8, &[u32])> =
                    self.cache.pending.iter().map(|p| (tag, p.key.0, p.key.1, &p.words[..])).collect();
                share.publish(id, &regions);
                self.cache.stats.published += 1;
                published = Some((share.clone(), id));
            }
        }
        let module = Rc::new(Mod { _m: module, used: Cell::new(false), published });
        self.cache.modules.push((Rc::downgrade(&module), chunk));
        self.cache.since_sweep += 1;
        if self.cache.since_sweep >= SWEEP_MODULES {
            self.refresh_marks();
        }
        let pending = std::mem::take(&mut self.cache.pending);
        for (i, p) in pending.into_iter().enumerate() {
            let es = entries_of(&p.block, &module, base + i as u32);
            self.cache.stats.blocks += 1;
            self.cache.compiled.insert((p.key, p.words), es.clone());
            self.cache.record_entries(p.key, p.pa, &es);
        }
    }

    fn compile_dispatcher(&mut self) {
        let wasm = translate::system_dispatcher(self.cfg.memory, self.cfg.names, self.engine.shared_table());
        let d = match self.engine.compile(&wasm) {
            Ok(d) => d,
            Err(_) => {
                self.reset();
                self.engine.compile(&wasm).expect("JIT dispatcher rejected by the engine")
            }
        };
        self.dispatcher = Some(d);
    }

    /// A free chunk of `batch` table entries: one never used, or one of an
    /// evicted module nothing refers to any more.
    fn alloc_chunk(&mut self) -> Option<u32> {
        let c = &mut self.cache;
        if c.free_chunks.is_empty() {
            let mut i = 0;
            while i < c.retired.len() {
                if c.retired[i].0.strong_count() == 0 {
                    c.free_chunks.push(c.retired.swap_remove(i).1);
                } else {
                    i += 1;
                }
            }
        }
        if let Some(k) = c.free_chunks.pop() {
            return Some(k);
        }
        let per = self.cfg.batch as u32;
        if (c.next_chunk + 1) * per <= TABLE_SIZE {
            c.next_chunk += 1;
            return Some(c.next_chunk - 1);
        }
        None
    }

    /// The jump cache entries lose their context (new epoch, ADR 0041): every
    /// region entered from now on is looked up by the host at least once and
    /// marks its module, also the ones that never left the jump cache.
    fn refresh_marks(&mut self) {
        self.cache.since_sweep = 0;
        self.new_epoch();
    }

    /// Evicts the modules none of whose regions was entered since the last
    /// eviction (ADR 0041), or, if all of them were, the older half: their
    /// regions leave the cache (they are translated again when hot), the jump
    /// cache entries lose their context, and the engine frees each module
    /// when its last reference goes. The marks of the others are cleared.
    /// False if there was nothing to evict.
    fn evict(&mut self) -> bool {
        let c = &mut self.cache;
        c.modules.retain(|(w, k)| {
            let alive = w.strong_count() > 0;
            if !alive {
                c.free_chunks.push(*k);
            }
            alive
        });
        if c.modules.is_empty() {
            return false;
        }
        // The lookups mark their entries: now the modules.
        for e in c.blocks.values_mut() {
            if std::mem::take(&mut e.used) {
                for v in &e.variants {
                    if let Some(b) = &v.block {
                        b.module.used.set(true);
                    }
                }
            }
        }
        let unused = c.modules.iter().filter(|(w, _)| w.upgrade().is_some_and(|m| !m.used.get())).count();
        let old_half = if unused == 0 { c.modules.len().div_ceil(2) } else { 0 };
        let mut dead = std::collections::HashSet::new();
        let mut live = Vec::with_capacity(c.modules.len());
        for (i, (w, k)) in c.modules.drain(..).enumerate() {
            let m = w.upgrade().expect("alive");
            if i < old_half || (unused > 0 && !m.used.get()) {
                dead.insert(Rc::as_ptr(&m) as usize);
                c.retired.push((w, k));
            } else {
                live.push((w, k));
            }
        }
        c.modules = live;
        let is_dead = |m: &Rc<Mod<E::Module>>| dead.contains(&(Rc::as_ptr(m) as usize));
        for e in c.blocks.values_mut() {
            e.variants.retain(|v| v.block.as_ref().is_none_or(|b| !is_dead(&b.module)));
            e.hot = None;
        }
        // Without resets the cold entries would pile up: those below the
        // threshold with nothing compiled go (their count starts again), and
        // the page index is rebuilt from what remains.
        let threshold = c.hot_threshold;
        c.blocks.retain(|_, e| !e.variants.is_empty() || e.seen >= threshold);
        c.front.fill(FrontSlot::EMPTY);
        c.pages.clear();
        for (k, e) in &c.blocks {
            for v in &e.variants {
                c.pages.entry(v.pa >> 12).or_default().push(*k);
            }
        }
        for p in &c.pending {
            c.pages.entry(p.pa >> 12).or_default().push(p.key);
        }
        c.compiled.retain(|_, es| !is_dead(&es[0].1.module));
        self.adopted.retain(|_, (w, _)| w.strong_count() > 0 && !dead.contains(&(w.as_ptr() as usize)));
        let c = &mut self.cache;
        c.stats.evictions += 1;
        c.stats.evicted_modules += dead.len() as u64;
        for (w, _) in &c.modules {
            if let Some(m) = w.upgrade() {
                m.used.set(false);
            }
        }
        self.refresh_marks();
        true
    }

    /// Discards all compiled code and resets the engine (table full or
    /// engine full). The pages stay watched: at most a few
    /// empty invalidations.
    fn reset(&mut self) {
        let c = &mut self.cache;
        c.blocks.clear();
        c.front.fill(FrontSlot::EMPTY);
        c.pages.clear();
        c.compiled.clear();
        c.next_chunk = 0;
        c.free_chunks.clear();
        c.modules.clear();
        c.retired.clear();
        c.since_sweep = 0;
        c.stats.resets += 1;
        self.adopted.clear();
        self.dispatcher = None;
        if let Some(k) = &mut self.counts {
            k.harvest(&mut self.engine);
        }
        self.engine.reset();
        self.engine.reserve(self.cfg.state_addr as usize + area::SIZE as usize);
        if let Some(k) = &mut self.counts {
            k.after_reset(&mut self.engine);
        }
        self.ram_key = None;
        self.init_area();
        self.new_epoch();
        // The waiting blocks count again in the pages.
        let c = &mut self.cache;
        for i in 0..c.pending.len() {
            let (k, pa) = (c.pending[i].key, c.pending[i].pa);
            c.pages.entry(pa >> 12).or_default().push(k);
        }
    }
}

/// The entries of `block` compiled as table entry `slot` of `module`, the
/// region's start first.
fn entries_of<M>(block: &Region, module: &Rc<Mod<M>>, slot: u32) -> Entries<M> {
    let first = block.entry_index();
    let mut es: Vec<(u64, Rc<Compiled<M>>)> = block
        .entries()
        .into_iter()
        .map(|(epc, bb, max)| {
            let c = Compiled { module: module.clone(), slot, max_steps: max as u8, bb: bb as u8 };
            (epc, Rc::new(c))
        })
        .collect();
    let at = es.iter().position(|e| e.1.bb as u32 == first).expect("region entry");
    es.swap(0, at);
    es.into()
}

/// The system-mode JIT as an object (for `vetro-machine`, which
/// does not know the engine).
pub trait SysJitDyn {
    fn run(&mut self, cpu: &mut Cpu, mmu: &mut Mmu, phys: &mut dyn SysPhys, budget: u64) -> SysRun;
    fn stats(&self) -> SysJitStats;
    /// True if it counts the interpreter's instructions ([`SysJit::profile_step`]).
    fn profiling(&self) -> bool {
        false
    }
    fn profile_step(&mut self, _cpu: &Cpu, _mmu: &mut Mmu, _phys: &mut dyn SysPhys) {}
    /// The clock for the next run ([`SysJit::set_time`]).
    fn set_time(&mut self, _c: Clock) {}
    /// Addresses that the regions do not contain ([`SysJit::set_stops`]).
    fn set_stops(&mut self, stops: &[u64]);
    /// WFE and YIELD left to the interpreter ([`SysJit::set_yields`]).
    fn set_yields(&mut self, on: bool);
    /// Code for cores in parallel ([`SysJit::set_parallel`]).
    fn set_parallel(&mut self, _on: bool) {}
    /// The flag that ends a run ([`SysJit::set_abort`]).
    fn set_abort(&mut self, _flag: std::sync::Arc<std::sync::atomic::AtomicBool>) {}
    /// Address of the step limit ([`SysJit::limit_addr`]), 0 if none.
    fn limit_addr(&mut self) -> usize {
        0
    }
    /// Forgets the software TLB's write entries ([`SysJit::flush_writes`]).
    fn flush_writes(&mut self) {}
    fn profile(&self) -> Option<&Profile> {
        None
    }
    /// [`SysJit::path_report`].
    fn path_report(&mut self, _n: usize, _hot: usize) -> Option<String> {
        None
    }
    /// The starts of the compiled regions ([`SysJit::hot_starts`]).
    fn hot_starts(&self) -> Vec<(u64, u8)> {
        Vec::new()
    }
    /// Keys hot at once ([`SysJit::seed_hot`]).
    fn seed_hot(&mut self, _keys: &[(u64, u8)]) {}
    /// The code shared with the other cores ([`SysJit::set_share`]).
    fn set_share(&mut self, _share: Option<std::sync::Arc<CodeShare>>) {}
}

impl<E: Engine> SysJitDyn for SysJit<E> {
    fn run(&mut self, cpu: &mut Cpu, mmu: &mut Mmu, phys: &mut dyn SysPhys, budget: u64) -> SysRun {
        SysJit::run(self, cpu, mmu, phys, budget)
    }
    fn stats(&self) -> SysJitStats {
        SysJit::stats(self)
    }
    fn hot_starts(&self) -> Vec<(u64, u8)> {
        SysJit::hot_starts(self)
    }
    fn seed_hot(&mut self, keys: &[(u64, u8)]) {
        SysJit::seed_hot(self, keys)
    }
    fn profiling(&self) -> bool {
        self.profile.is_some()
    }
    fn set_time(&mut self, c: Clock) {
        SysJit::set_time(self, c)
    }
    fn set_stops(&mut self, stops: &[u64]) {
        SysJit::set_stops(self, stops)
    }
    fn set_yields(&mut self, on: bool) {
        SysJit::set_yields(self, on)
    }
    fn set_parallel(&mut self, on: bool) {
        SysJit::set_parallel(self, on)
    }
    fn set_abort(&mut self, flag: std::sync::Arc<std::sync::atomic::AtomicBool>) {
        SysJit::set_abort(self, flag)
    }
    fn limit_addr(&mut self) -> usize {
        SysJit::limit_addr(self)
    }
    fn flush_writes(&mut self) {
        SysJit::flush_writes(self)
    }
    fn set_share(&mut self, share: Option<std::sync::Arc<CodeShare>>) {
        SysJit::set_share(self, share)
    }
    fn profile_step(&mut self, cpu: &Cpu, mmu: &mut Mmu, phys: &mut dyn SysPhys) {
        SysJit::profile_step(self, cpu, mmu, phys)
    }
    fn profile(&self) -> Option<&Profile> {
        SysJit::profile(self)
    }
    fn path_report(&mut self, n: usize, hot: usize) -> Option<String> {
        SysJit::path_report(self, n, hot)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use vetro_cpu::sys::SysConfig;

    /// ADR 0060: a TLB group lists each slot once, its bitmap is exactly
    /// the slots in its list, and when it loses count (more than
    /// `TlbGroup::MAX` slots) both are emptied, so that after the flush that
    /// clears `overflow` it lists again from nothing. Red (tried) without the
    /// bitmap check (duplicates) and without clearing the bitmap.
    #[test]
    fn tlb_group_lists_each_slot_once() {
        let slots = (area::TLB_TABLES * area::TLB_ENTRIES) as usize;
        let check = |g: &TlbGroup| {
            let mut seen = vec![false; slots];
            for &e in &g.filled {
                let i = e as usize / 16;
                assert!(!seen[i], "slot {i} listed twice");
                seen[i] = true;
            }
            for (i, &s) in seen.iter().enumerate() {
                assert_eq!(g.listed[i / 64] >> (i % 64) & 1 != 0, s, "bitmap of slot {i}");
            }
        };
        let mut g = TlbGroup::default();
        // Every slot noted three times, in a scattered order, up to MAX.
        let order = |k: usize| k * 7919 % slots;
        for k in 0..3 * TlbGroup::MAX {
            let i = order(k % TlbGroup::MAX);
            g.note((i * 16) as u32, i);
        }
        assert!(!g.overflow);
        assert_eq!(g.filled.len(), TlbGroup::MAX);
        check(&g);
        // One more slot: the count is lost, list and bitmap emptied.
        let i = order(TlbGroup::MAX);
        g.note((i * 16) as u32, i);
        assert!(g.overflow && g.filled.is_empty());
        check(&g);
        g.note(0, 0);
        assert!(g.filled.is_empty());
        // The flush of an overflowed group clears `overflow` (flush_group).
        g.overflow = false;
        for k in 0..10 {
            let i = order(k);
            g.note((i * 16) as u32, i);
            g.note((i * 16) as u32, i);
        }
        assert_eq!(g.filled.len(), 10);
        check(&g);
    }

    /// No RAM: with the MMU off the fetch translation reads nothing.
    struct NoRam;

    impl PhysMemory for NoRam {
        fn read(&mut self, _pa: u64, _buf: &mut [u8]) -> Result<(), BusError> {
            Err(BusError::Decode)
        }
        fn write(&mut self, _pa: u64, _data: &[u8]) -> Result<(), BusError> {
            Err(BusError::Decode)
        }
    }

    impl SysPhys for NoRam {
        fn ram_read(&mut self, _pa: u64, _buf: &mut [u8]) -> bool {
            false
        }
        fn ram_write(&mut self, _pa: u64, _data: &[u8]) -> Option<bool> {
            None
        }
        fn watch_code(&mut self, _page: u64) -> bool {
            false
        }
        fn is_watched(&self, _page: u64) -> bool {
            false
        }
        fn take_code_dirty(&mut self, _out: &mut Vec<u64>) {}
    }

    struct TestRam;
    impl PhysMemory for TestRam {
        fn read(&mut self, _: u64, _: &mut [u8]) -> Result<(), BusError> {
            panic!("unexpected device read")
        }
        fn write(&mut self, _: u64, _: &[u8]) -> Result<(), BusError> {
            panic!("probe must not write memory")
        }
    }
    impl SysPhys for TestRam {
        fn ram_read(&mut self, pa: u64, buf: &mut [u8]) -> bool {
            buf.fill(0xa5);
            (0x1000..0x4000).contains(&pa)
        }
        fn ram_write(&mut self, _: u64, _: &[u8]) -> Option<bool> {
            panic!("probe must not write RAM")
        }
        fn watch_code(&mut self, _: u64) -> bool {
            false
        }
        fn is_watched(&self, page: u64) -> bool {
            page == 2
        }
        fn write_trapped(&self, page: u64) -> bool {
            page == 3
        }
        fn take_code_dirty(&mut self, _: &mut Vec<u64>) {}
    }
    #[test]
    fn data_invalidation_respects_block_size_tags_and_second_ways() {
        let mut ix = DataIndex::new();
        let mut stats = SysJitStats::default();
        let mut victims = vec![0; DataIndex::SLOTS];
        let mut mem = vec![0u8; DataIndex::SLOTS * 16];
        let tags = [
            (0xcd00_0001_0010_1000, 12),
            (0x1_0010_2000, 12),
            (0x1_0001_3000, 21),
            (0x1_0020_0000, 21),
            (0x1_00a1_3000, 30),
            (0x1_4000_0000, 30),
        ];
        for (i, &(tag, shift)) in tags.iter().enumerate() {
            ix.insert(tag, i, shift);
            state::write_u64(&mut mem, 16 * i, 0, tag);
        }
        ix.invalidate(0x1_0010_1fff, &mut mem, 0, &mut victims, &mut stats);
        for (i, &(tag, _)) in tags.iter().enumerate() {
            let evict = i % 2 == 0;
            assert_eq!(state::read_u64(&mem, 16 * i, 0), if evict { area::TLB_INVALID } else { tag });
            assert_eq!(victims[i], if evict { tag } else { 0 });
        }
        assert_eq!(stats.flushed_entries, 3);
    }

    #[test]
    fn data_range_index_matches_full_scan_after_slot_reuse_and_eviction() {
        let mut ix = DataIndex::new();
        let mut stats = SysJitStats::default();
        let mut victims = vec![0; DataIndex::SLOTS];
        let mut mem = vec![0u8; DataIndex::SLOTS * 16];
        let mut tags = vec![area::TLB_INVALID; DataIndex::SLOTS];
        for i in 0..tags.len() {
            state::write_u64(&mut mem, 16 * i, 0, area::TLB_INVALID);
        }
        let mut v = 1234567u64;
        for sweep in 0..64 {
            for j in 0..972 {
                v = v.wrapping_mul(6364136223846793005).wrapping_add(1);
                let idx = ((v >> 32) as usize) % tags.len();
                let tag = ((v >> 56) << 30) | ((v & 1) << 55) | (v & 0x3ffff000);
                tags[idx] = if j % 19 == 0 {
                    area::TLB_INVALID
                } else {
                    ix.insert(tag, idx, 30);
                    tag
                };
                state::write_u64(&mut mem, 16 * idx, 0, tags[idx]);
            }
            let target = tags[(v >> 32) as usize % tags.len()] & RANGE;
            ix.invalidate(target, &mut mem, 0, &mut victims, &mut stats);
            for (i, t) in tags.iter_mut().enumerate() {
                if *t & RANGE == target {
                    *t = area::TLB_INVALID;
                }
                assert_eq!(state::read_u64(&mem, i * 16, 0), *t, "sweep {sweep}, index {i}");
            }
        }
        assert!(stats.flushed_entries > 500);
        assert!(stats.tlb_scanned < 64 * DataIndex::SLOTS as u64 / 4);
    }

    #[test]
    fn kernel_banks_match_roots_and_flush_watched_stores() {
        let mut cpu = Cpu::new();
        cpu.reset_system(SysConfig::default());
        let mut c: Cache<()> = Cache::new(1, 16);
        let mut m = vec![0u8; 16 + area::SIZE as usize];
        for i in 0..DataIndex::SLOTS {
            state::write_u64(&mut m, 16 + area::TLB as usize + 16 * i, 0, area::TLB_INVALID);
        }
        let mut host = SysHost {
            cache: &mut c,
            mmu: &mut Mmu::new(Mmu::PA_BITS_CORTEX_A53),
            phys: &mut TestRam,
            v: &cpu.v,
            regs: translation_regs(&cpu),
            el: 1,
            fl: 1,
            dispatch_half: 1,
            ram: Some((0x1000, 0x8000, 0x10000)),
        };
        let va = 0xffff_8000_0040_1000;
        let slot = |m: &[u8], write| {
            area::tlb(1, write) as usize + state::read_u32(m, 16, area::KERNEL_BASE) as usize + 16
        };
        for (root, hit) in [(7, false), (8, false), (7, true), (9, false), (8, false)] {
            host.cache.hi = root << 12;
            host.cache.bind_tables(&mut m, 1);
            let e = slot(&m, false);
            assert_eq!(state::read_u64(&m, e, 0) == va, hit);
            if hit {
                assert_eq!(state::read_u64(&m, e, 8).wrapping_add(va), 0x8000 + root * 4096);
            }
            assert!(host.fill(&mut m, va, 0x1000 + root * 4096, false, true, 1));
            assert!(host.fill(&mut m, va, 0x1000 + root * 4096, true, true, 1));
        }
        for g in 0..host.cache.groups.len() {
            host.cache.flush_group(&mut m, g, true);
        }
        for root in [9, 8] {
            host.cache.hi = root << 12;
            host.cache.bind_tables(&mut m, 1);
            assert_eq!(state::read_u64(&m, slot(&m, true), 0), area::TLB_INVALID);
            assert_eq!(state::read_u64(&m, slot(&m, false), 0), va);
        }
    }

    #[test]
    fn user_copy_rebinds_only_after_a_valid_access_and_isolates_banks() {
        let mut cpu = Cpu::new();
        cpu.reset_system(SysConfig::default());
        let mut c: Cache<()> = Cache::new(1, 16);
        let mut mem = vec![0; 16 + area::SIZE as usize];
        let mut host = SysHost {
            cache: &mut c,
            mmu: &mut Mmu::new(Mmu::PA_BITS_CORTEX_A53),
            phys: &mut TestRam,
            v: &cpu.v,
            regs: translation_regs(&cpu),
            el: 1,
            fl: 1,
            dispatch_half: 0,
            ram: Some((0x1000, 0x8000, 0x5000)),
        };
        let at = 16;
        let old = at + area::tlb(0, false) as usize + area::tlb_slot(0x1000) * 16;
        let new = at + area::tlb(0, false) as usize + area::tlb_slot(0x2000) * 16;
        // As in init_area, unused tags start invalid in both banks.
        for slot in 0..DataIndex::SLOTS {
            state::write_u64(&mut mem, at + area::TLB as usize + 16 * slot, 0, area::TLB_INVALID);
        }
        let load = translate::SIZE_UNPRIV | 8;
        assert!(host.ld(&mut mem, 0x1fff, load).is_err());
        assert!(!host.cache.utlb_ok());
        assert_eq!(state::read_u32(&mem, at, off::UTLB), 0);
        assert!(host.ld(&mut mem, 0x1000, load).is_ok());
        assert!(host.cache.utlb_ok());
        assert_eq!(state::read_u32(&mem, at, off::UTLB), 1);
        assert_eq!(state::read_u64(&mem, old, 0), 0x1000);

        host.cache.lo = 0x3000;
        host.regs.ttbr0 = 0x3000;
        state::write_u32(&mut mem, at, off::UTLB, 0);
        host.regs.sctlr |= sctlr::E0E;
        assert!(host.ld(&mut mem, 0x2000, load).is_ok());
        assert!(!host.cache.utlb_ok());
        assert_eq!(state::read_u32(&mem, at, off::UTLB), 0);
        host.regs.sctlr &= !sctlr::E0E;
        assert!(host.ld(&mut mem, 0x2000, load).is_ok());
        let bank = state::read_u32(&mem, at, area::USER_BASE) as usize - at;
        assert_eq!(bank, area::BANK_STRIDE as usize);
        assert_eq!(state::read_u64(&mem, old + bank, 0), area::TLB_INVALID);
        assert_eq!(state::read_u64(&mem, new + bank, 0), 0x2000);
        assert_eq!(state::read_u64(&mem, old, 0), 0x1000);
        host.cache.lo = 0x4000;
        host.cache.bind_tables(&mut mem, 0);
        assert_eq!(state::read_u32(&mem, at, area::USER_BASE), at as u32);
        assert_eq!(state::read_u64(&mem, old, 0), area::TLB_INVALID);
        assert_eq!(state::read_u32(&mem, at, off::UTLB), 1);
        assert!(!host.fill(&mut mem, 0x2000, 0x2000, true, true, 0));
        assert!(!host.fill(&mut mem, 0x3000, 0x3000, true, true, 0));
    }

    #[test]
    fn cross_half_resolve_returns_to_the_context_selector() {
        let mut cpu = Cpu::new();
        cpu.reset_system(SysConfig::default());
        let mut c: Cache<()> = Cache::new(1, 16);
        let mut mem = vec![0; 16 + area::SIZE as usize];
        let mut host = SysHost {
            cache: &mut c,
            mmu: &mut Mmu::new(Mmu::PA_BITS_CORTEX_A53),
            phys: &mut TestRam,
            v: &cpu.v,
            regs: translation_regs(&cpu),
            el: 1,
            fl: 1,
            dispatch_half: 0,
            ram: Some((0x1000, 0x8000, 0x5000)),
        };
        state::write_u64(&mut mem, 16, off::PC, 0xffff_0000_0000_0000);
        assert!(!host.resolve(&mut mem));
        assert!(host.cache.missed.is_none());
        assert_eq!(host.cache.stats.lookups, 0);
    }

    #[test]
    fn atomic_probe_fills_only_ordinary_aligned_ram_without_writing() {
        let mut cpu = Cpu::new();
        cpu.reset_system(SysConfig::default());
        let mut c: Cache<()> = Cache::new(1, 16);
        let mut mem = vec![0; 16 + area::SIZE as usize];
        let mut host = SysHost {
            cache: &mut c,
            mmu: &mut Mmu::new(Mmu::PA_BITS_CORTEX_A53),
            phys: &mut TestRam,
            v: &cpu.v,
            regs: translation_regs(&cpu),
            el: 1,
            fl: 1,
            dispatch_half: 0,
            ram: Some((0x1000, 0x8000, 0x5000)),
        };
        let tag = |addr, write| 16 + area::tlb(1, write) as usize + area::tlb_slot(addr) * 16;
        for addr in [0x1001, 0x1fff, 0x2000, 0x3000, 0x4000] {
            assert!(host.ld(&mut mem, addr, translate::SIZE_RMW | 8).is_err());
            assert_eq!(state::read_u64(&mem, tag(addr, true), 0), 0);
        }
        for n in [1, 2, 4, 8] {
            assert_eq!(host.ld(&mut mem, 0x1010, translate::SIZE_RMW | n), Ok(0));
            for write in [false, true] {
                assert_eq!(state::read_u64(&mem, tag(0x1010, write), 0), 0x1000);
                assert_eq!(state::read_u64(&mem, tag(0x1010, write), 8), 0x7000);
            }
        }
    }

    #[test]
    fn interpreter_cache_respects_remaps_and_replacements() {
        let mut cpu = Cpu::new();
        cpu.reset_system(SysConfig::default());
        let regs = translation_regs(&cpu);
        let mut mmu = Mmu::new(Mmu::PA_BITS_CORTEX_A53);
        let mut cache: Cache<()> = Cache::new(1, 16);
        let pc = 0x2000;
        let key = (pc, 1);
        let ctx = cache.ctx(1, pc);
        let slot = front_index(key) & (ONE_SLOTS - 1);
        cache.record(key, pc, None);
        assert_eq!(cache.lookup(pc, 1, ctx, &regs, 1, &mut mmu, &mut NoRam), Look::One);
        assert_eq!(cache.one[slot], (pc, ctx, 0));
        cache.blocks.clear();
        // A new mapping at the same virtual address cannot reuse the hint.
        cache.lo = 0x4000;
        let next = cache.ctx(1, pc);
        assert_ne!(ctx, next);
        assert_eq!(cache.lookup(pc, 1, next, &regs, 1, &mut mmu, &mut NoRam), Look::Translate(pc));
        cache.inval_gen += 1;
        assert_eq!(cache.lookup(pc, 1, ctx, &regs, 1, &mut mmu, &mut NoRam), Look::Translate(pc));
        cache.record(key, pc, None);
        assert_eq!(cache.one[slot], (0, 0, 0));
    }

    #[test]
    fn fetch_context_tracks_only_the_selected_table_and_preserves_flags() {
        let mut c: Cache<()> = Cache::new(64, 16);
        let low = 0x1000;
        let high = 0xffff_0000_0000_1000;
        let user = c.ctx(0, low);
        let kernel = c.ctx(1, high);
        assert_ne!(c.ctx(1, low) >> CTX_SHIFT, user >> CTX_SHIFT);
        assert_ne!(c.ctx(1, low), kernel);
        assert_eq!(c.ctx(2, low), user | 2);
        c.lo = 0x3000;
        assert_ne!(c.ctx(0, low), user);
        assert_eq!(c.ctx(1, high), kernel);
        c.lo = 0;
        c.hi = 0x4000;
        assert_eq!(c.ctx(0, low), user);
        assert_ne!(c.ctx(1, high), kernel);
        c.hi = 0;
        assert_eq!(c.ctx(1, high), kernel);
    }

    #[test]
    fn asid_retirement_separates_fetches_even_at_one_root() {
        let mut c: Cache<()> = Cache::new(1, 0);
        let mut mem = vec![0; area::SIZE as usize];
        let mut r = translation_regs(&Cpu::new());
        let pc = 0x1820;
        let high = 0xffff_0000_0000_1820;
        r.tcr = tcr::AS;
        r.ttbr0 = 0x1234_0000_0000_1000;
        r.ttbr1 = 0x5634_0000_0000_2000;
        c.lo = r.ttbr0 & !TTBR_ASID;
        c.hi = r.ttbr1 & !TTBR_ASID;
        c.select_asid(&r);
        assert_eq!(c.fetch_asid, 0x1234);
        let a = c.ctx(0, pc);
        let privileged = c.ctx(1, pc);
        let upper = c.ctx(1, high);
        c.install_jc(&mut mem, pc, a, 4);
        r.tcr |= tcr::A1;
        c.select_asid(&r);
        assert_eq!(c.fetch_asid, 0x5634);
        let b = c.ctx(0, pc);
        assert_ne!(a, b);
        assert_eq!(c.ctx(1, high), upper);
        c.install_jc(&mut mem, pc, b, 8);
        c.invalidate_asids(&[7, 0x1234]);
        assert_eq!(c.ctx(0, pc), b);
        assert_eq!(c.probe_jc(&mem, pc, b), Some(8));
        assert_ne!(c.ctx(1, high), upper);
        r.tcr &= !tcr::A1;
        c.select_asid(&r);
        let new = c.ctx(0, pc);
        assert_ne!(new, a);
        assert_ne!(c.ctx(1, pc), privileged);
        assert_eq!(c.probe_jc(&mem, pc, new), None);
        c.invalidate_asids(&[0x1234]);
        assert_ne!(c.ctx(0, pc), new);
        r.tcr &= !tcr::AS;
        c.select_asid(&r);
        assert_eq!(c.fetch_asid, 0x34);
    }

    #[test]
    fn jump_pair_checks_full_context_even_when_tags_hash_together() {
        let mut c: Cache<()> = Cache::new(64, 16);
        let mut m = vec![0; 16 + area::SIZE as usize];
        let pc = 0x180000040;
        let a = 1 << CTX_SHIFT;
        // Find actual collisions for the configured cache size. All
        // three contexts must occupy the same first and second ways.
        let mut collisions = (a + 1..=u32::MAX).filter(|&ctx| area::jc_slot(pc, ctx) == area::jc_slot(pc, a));
        let b = collisions.next().unwrap();
        let miss = collisions.next().unwrap();
        assert_eq!(c.jc_ways(pc, a), c.jc_ways(pc, b));
        c.install_jc(&mut m, pc, a, 0x103);
        c.install_jc(&mut m, pc, b, 0x207);
        assert_eq!(c.probe_jc(&m, pc, a), Some(3));
        assert_eq!(c.probe_jc(&m, pc, b), Some(7));
        assert_eq!(c.probe_jc(&m, pc, miss), None);
        let (first, _) = c.jc_ways(pc, b);
        state::write_u32(&mut m, first, 8, 0);
        c.install_jc(&mut m, pc, miss, 0x309);
        assert_eq!(c.probe_jc(&m, pc, a), Some(3));
        assert_eq!(c.probe_jc(&m, pc, b), None);
        assert_eq!(c.probe_jc(&m, pc, miss), Some(9));
    }

    #[test]
    fn same_library_entry_survives_context_and_image_switches() {
        let mut c: Cache<()> = Cache::new(64, 16);
        let mut mem = vec![0u8; 16 + area::SIZE as usize];
        let pc = 0x1_8000_1040;
        for id in 1..=4 {
            c.install_jc(&mut mem, pc, id << CTX_SHIFT, 0x100 + id);
        }
        let stride = area::JC_ENTRIES as u64 * 4;
        for n in 1..=3 {
            c.install_jc(&mut mem, pc + stride * n, 1 << CTX_SHIFT, 0x102);
        }
        for id in 1..=4 {
            assert_eq!(c.probe_jc(&mem, pc, id << CTX_SHIFT), Some(id as u8));
        }
        assert_eq!(c.probe_jc(&mem, pc, 5 << CTX_SHIFT), None);
        c.jump_index.invalidate(pc & RANGE, &mut mem, c.at + area::JC as usize);
        for id in 1..=4 {
            assert_eq!(c.probe_jc(&mem, pc, id << CTX_SHIFT), None);
        }
    }

    #[test]
    fn jump_range_index_matches_full_scan() {
        let mut c: Cache<()> = Cache::new(64, 16);
        let mut mem = vec![0u8; 16 + area::SIZE as usize];
        let base = c.at + area::JC as usize;
        let mut seed = 0xfeeb_d00d_1234_5678u64;
        for i in 0..96 {
            for _ in 0..300 {
                seed ^= seed << 13;
                seed ^= seed >> 7;
                seed ^= seed << 17;
                // Exercise both ways and frequent hash collisions.
                let pc = ((seed >> 40 & 31) * 257 << 30) | (seed & 0x1_fffc);
                c.install_jc(&mut mem, pc, 7 | (seed >> 28) as u32, 0x103);
            }
            let range = ((i & 31) * 257) << 30;
            let mut reference = mem.clone();
            for entry in reference[base..base + (area::JC_ENTRIES * 16) as usize].chunks_exact_mut(16) {
                if state::read_u64(entry, 0, 0) & RANGE == range {
                    entry.fill(0);
                }
            }
            c.jump_index.invalidate(range, &mut mem, base);
            assert!(mem == reference, "bad invalidation after round {i}");
            let bucket = JumpIndex::bucket(range);
            let start = bucket * JumpIndex::WORDS;
            let mut active = c.jump_index.active[bucket].clone();
            active.sort_unstable();
            let expected: Vec<_> =
                (0..JumpIndex::WORDS).filter(|&j| c.jump_index.words[start + j] != 0).collect();
            assert_eq!(active, expected);
        }
    }

    /// The cold front counts every entry exactly like the map alone: keys
    /// that share a front slot push each other out (into the map and back)
    /// and each still becomes hot at exactly the threshold, also when a
    /// region is recorded for a key while it is in the front. Fails if a key
    /// pushed out of the front loses its count (tried), or if `record`
    /// forgets it.
    /// Keep three regions that collided in the old 8192-entry PC index.
    #[test]
    fn the_jump_cache_keeps_pcs_the_small_cache_mixed() {
        let mut c: Cache<()> = Cache::new(64, 16);
        let mut mem = vec![0u8; 16 + area::SIZE as usize];
        let pcs = [0x40_0000u64, 0x40_0000 + 4 * 8192, 0x40_0000 + 8 * 8192];
        for (k, &pc) in pcs.iter().enumerate() {
            c.install_jc(&mut mem, pc, 7, (k as u32 + 1) << 8 | 3);
        }
        for &pc in &pcs {
            assert_eq!(c.probe_jc(&mem, pc, 7), Some(3), "pc {pc:#x} evicted");
        }
        assert_eq!(c.stats.jc_evicts, 0);
        // Another context is a miss, not a hit.
        assert_eq!(c.probe_jc(&mem, pcs[0], 8), None);
    }

    #[test]
    fn early_cold_counts_stop_at_promotion_and_respect_flags() {
        let mut c: Cache<()> = Cache::new(4, 16);
        let key = (0x4000_0000, 1);
        assert!(!c.still_cold(key));
        c.put_front(key, 1);
        assert!(!c.still_cold((key.0, 0)));
        assert!(c.still_cold(key));
        assert!(c.still_cold(key));
        assert!(!c.still_cold(key));
        assert_eq!(c.stats.lookups, 2);
        let mut cpu = Cpu::new();
        cpu.reset_system(SysConfig::default());
        let mut mmu = Mmu::new(Mmu::PA_BITS_CORTEX_A53);
        assert_eq!(
            c.lookup(key.0, key.1, 129, &translation_regs(&cpu), 1, &mut mmu, &mut NoRam),
            Look::Translate(key.0)
        );
        c.record(key, key.0, None);
        assert!(!c.still_cold(key));
        let other = (key.0 + 4, 1);
        c.put_front(other, 1);
        c.seed(&[other]);
        assert!(!c.still_cold(other));
    }

    #[test]
    fn the_cold_front_counts_like_the_map() {
        const THRESHOLD: u32 = 300;
        let mut cpu = Cpu::new();
        cpu.reset_system(SysConfig::default());
        let regs = translation_regs(&cpu);
        let mut mmu = Mmu::new(Mmu::PA_BITS_CORTEX_A53);
        let mut c: Cache<()> = Cache::new(THRESHOLD, 16);
        // Six keys in one front slot, some in another, two flag values.
        let slot = front_index((0x4000_0000, 1));
        let mut keys: Vec<Key> = (0x4000_0000u64..)
            .step_by(4)
            .map(|pc| (pc, 1))
            .filter(|&k| front_index(k) == slot)
            .take(6)
            .collect();
        keys.extend((0..6u64).map(|i| (0x4010_0000 + 4 * i, (i % 2) as u8)));
        let mut count: HashMap<Key, u32> = HashMap::new();
        let mut x = 0x2545_f491_4f6c_dd1du64;
        for n in 0..20_000 {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            let k = keys[(x % keys.len() as u64) as usize];
            if n == 200 {
                // A region is recorded for the key in the shared slot (no
                // code here: `None`, the interpreter's, at another page)
                // while it is in the front.
                let r = c.front[slot].key();
                assert!(count.get(&r).is_some_and(|&n| n > 1), "test too weak");
                c.record(r, 0x1000, None);
            }
            let look = c.lookup(k.0, k.1, 1 << CTX_SHIFT | k.1 as u32, &regs, 1, &mut mmu, &mut NoRam);
            let seen = count.entry(k).or_default();
            *seen += 1;
            let want = if *seen < THRESHOLD { Look::Cold } else { Look::Translate(k.0) };
            assert_eq!(look, want, "lookup {n} of {k:x?} (count {seen})");
        }
        assert!(c.stats.front_hits > 500 && c.stats.look_new == keys.len() as u64, "{:?}", c.stats);
    }

    /// ADR 0063: a seeded key translates at its first lookup, also when it
    /// was already counting in the cold front or in the map; the keys not
    /// seeded still wait for the threshold. Fails if the seed leaves a key
    /// in the front (it would be counted from there and stay cold) or sets
    /// it at the threshold minus more than one.
    #[test]
    fn seeded_keys_are_hot_at_their_first_lookup() {
        const THRESHOLD: u32 = 256;
        let mut cpu = Cpu::new();
        cpu.reset_system(SysConfig::default());
        let regs = translation_regs(&cpu);
        let mut mmu = Mmu::new(Mmu::PA_BITS_CORTEX_A53);
        let mut c: Cache<()> = Cache::new(THRESHOLD, 16);
        let mut look = |c: &mut Cache<()>, k: Key| {
            c.lookup(k.0, k.1, 1 << CTX_SHIFT | k.1 as u32, &regs, 1, &mut mmu, &mut NoRam)
        };
        let (in_front, in_map, fresh, other) =
            ((0x4000_0000, 1), (0x4000_1000, 0), (0x4000_2000, 1), (0x4000_3000, 1));
        // One key counting in the front, one pushed into the map.
        for _ in 0..3 {
            assert_eq!(look(&mut c, in_front), Look::Cold);
        }
        c.record(in_map, 0x9000, None);
        c.seed(&[in_front, in_map, fresh, fresh]);
        assert_ne!(c.front[front_index(in_front)].key(), in_front, "a seeded key left in the front");
        assert_eq!(look(&mut c, in_front), Look::Translate(in_front.0));
        assert_eq!(look(&mut c, fresh), Look::Translate(fresh.0));
        // `in_map` has a variant for another page: translated for this one.
        assert_eq!(look(&mut c, in_map), Look::Translate(in_map.0));
        for n in 1..THRESHOLD {
            assert_eq!(look(&mut c, other), Look::Cold, "unseeded key, entry {n}");
        }
        assert_eq!(look(&mut c, other), Look::Translate(other.0));
    }
}
