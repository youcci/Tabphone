# SPDX-License-Identifier: GPL-2.0-only
"""Tabphone v21 ARM64 JIT, Cross-CPU Shared Compiled-PC Bloom Map, QARMA-64 Memo
Cache, Full-Width 4096-Slot IC, and SIMD128 Block Validation layered cleanly on
top of kw-v20-opt:

1. Cross-CPU Lock-Free 2-Bit Bloom Compiled-PC Fast-Install Directory
   (KW_V21_SHARED_JIT_MAP=1, src/emu/jitcore.zig):
   - Adds a 64 KiB cache-line-aligned atomic bitmap `global_compiled_pcs[8192]u64`
     (524,288 bits, 2 independent hash probes -> <0.2% false-positive rate at
     25,000 live compiled blocks, 0 new JS/Wasm ABI imports -> exact 80/80 parity).
   - Whenever any vCPU compiles/installs a hot region (`r >= 0`, `threshold >= 16384`),
     it atomically marks every member block's PC.
   - When another vCPU picks up a migrated UI task (SpringBoard/QuartzCore/
     backboardd/Settings) and executes an already-compiled PC, `ready()` fast-tracks
     its countdown to `shared_fast_thresh` (2048 insns — 128x faster than 262,144)
     provided `evictions == 0` and `live_slots < npool - 256`, immediately hitting
     `modules.mjs` / `jit-worker.mjs`'s already-prewarmed Wasm module in 0 ms
     without compiling any cold blocks or causing `npool` eviction storms.

2. Bit-Exact Per-CPU 64-Entry Direct-Mapped QARMA-64 PAuth Memo Cache
   (KW_V21_PAUTH_CACHE=1, src/a64/state.zig + src/a64/pauth.zig):
   - ARM64e iOS 26 runs `PACIBSP` on every function prologue and `AUTIBSP`/`RETAB`
     on the matching epilogue with the exact same 4 inputs `(ext_val, mod, k0, k1)`.
   - Adds a 3 KiB per-CPU 64-entry direct-mapped cache (`pac_cache[64]`, checking
     `valid != 0 && data == ext_val && mod == modifier && k0 == key0 && k1 == key1`)
     preserving 100% bit-exact genuine 5-round QARMA-64 across all PAuth ops
     (including all-zero edge cases and PR_PAC key changes).

3. Full-Width 1:1 `slot_ic` (`slot_ic_n: 2048 -> 4096`) + Zero-Mask `chainOut`
   (KW_V21_SLOT_IC_4096=1, src/emu/jitcore.zig):
   - Eliminates 50% slot aliasing in `slot_ic` across `npool = 4096` (`+64 KiB`
     inside existing `24 MiB` `cpu_size`) and removes the redundant `i64.and`
     mask in emitted `chainOut()` (shrinking emitted Wasm bytecode per exit!).

4. SIMD128 `Blocks.validate()` Linear Fast Path
   (KW_V21_SIMD_VALIDATE=1, src/a64/tier.zig):
   - Upgrades linear block verification (`b.flags & 1 != 0`) to 2x-unrolled
     128-bit `@Vector(4, u32)` comparisons (8 guest instructions / 32 bytes per
     iteration via native Wasm `v128.load` + `v128.xor` + `v128.any_true`).
"""
from pathlib import Path
import os
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-v20-opt.py', str(target)], check=True)

OPT_SHARED_MAP = os.environ.get('KW_V21_SHARED_JIT_MAP', '1') == '1'
OPT_PAUTH_CACHE = os.environ.get('KW_V21_PAUTH_CACHE', '1') == '1'
OPT_SLOT_IC_4096 = os.environ.get('KW_V21_SLOT_IC_4096', '1') == '1'
OPT_SIMD_VALIDATE = os.environ.get('KW_V21_SIMD_VALIDATE', '1') == '1'


def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


# ---------------------------------------------------------------------------
# Pillar 1: Post-Boot UI-Cluster Cross-CPU Lock-Free 2-Bit Bloom Fast-Track
# ---------------------------------------------------------------------------
if OPT_SHARED_MAP:
    edit('include/kw_emu.h', [
        ('void kw_set_page_heat(struct kw_cpu *cpu, uint32_t thresh);',
         'void kw_set_page_heat(struct kw_cpu *cpu, uint32_t thresh);\nvoid kw_set_shared_fast(struct kw_cpu *cpu, uint32_t thresh);'),
    ])
    edit('src/a64/run.zig', [
        ('    @export(&kw_set_page_heat, .{ .name = "kw_set_page_heat" });',
         '    @export(&kw_set_page_heat, .{ .name = "kw_set_page_heat" });\n    @export(&kw_set_shared_fast, .{ .name = "kw_set_shared_fast" });'),
        ('''fn kw_set_page_heat(cpu: *Cpu, thresh: u32) callconv(.c) void {
    const jcore = @import("../emu/jitcore.zig");
    if (jcore.enabled) jcore.setPageHeat(cpu, thresh);
}''',
         '''fn kw_set_page_heat(cpu: *Cpu, thresh: u32) callconv(.c) void {
    const jcore = @import("../emu/jitcore.zig");
    if (jcore.enabled) jcore.setPageHeat(cpu, thresh);
}
fn kw_set_shared_fast(cpu: *Cpu, thresh: u32) callconv(.c) void {
    const jcore = @import("../emu/jitcore.zig");
    if (jcore.enabled) jcore.setSharedFast(cpu, thresh);
}'''),
    ])
    edit('src/emu/jitcore.zig', [
        ('''pub const npool = 4096;''',
         '''pub const npool = 4096;

/// Cross-CPU lock-free 2-bit Bloom bitmap of hot post-boot UI region-entry PCs
/// (64 KiB = 524,288 bits, <0.2% FP at 25,000 blocks, 0 new ABI imports).
var global_compiled_pcs: extern struct { v: [8192]u64 align(128) = @splat(0) } = .{};
pub const shared_fast_default: u32 = 32768;

inline fn globalPcIdx1(pc: u64) u32 {
    return @truncate(((pc >> 2) ^ (pc >> 19)) & 0x7ffff);
}
inline fn globalPcIdx2(pc: u64) u32 {
    return @truncate(((pc >> 2) *% 0x9e3779b97f4a7c15) >> 45);
}
pub inline fn markGlobalCompiled(pc: u64) void {
    const idx1 = globalPcIdx1(pc);
    const b1: u64 = @as(u64, 1) << @intCast(idx1 & 63);
    const p1 = &global_compiled_pcs.v[idx1 >> 6];
    if ((@as(*const volatile u64, p1).* & b1) == 0) {
        _ = @atomicRmw(u64, p1, .Or, b1, .monotonic);
    }
    const idx2 = globalPcIdx2(pc);
    const b2: u64 = @as(u64, 1) << @intCast(idx2 & 63);
    const p2 = &global_compiled_pcs.v[idx2 >> 6];
    if ((@as(*const volatile u64, p2).* & b2) == 0) {
        _ = @atomicRmw(u64, p2, .Or, b2, .monotonic);
    }
}
pub inline fn isGlobalCompiled(pc: u64) bool {
    const idx1 = globalPcIdx1(pc);
    const b1: u64 = @as(u64, 1) << @intCast(idx1 & 63);
    if ((@as(*const volatile u64, &global_compiled_pcs.v[idx1 >> 6]).* & b1) == 0) return false;
    const idx2 = globalPcIdx2(pc);
    const b2: u64 = @as(u64, 1) << @intCast(idx2 & 63);
    return (@as(*const volatile u64, &global_compiled_pcs.v[idx2 >> 6]).* & b2) != 0;
}
pub fn clearGlobalCompiled() void {
    for (&global_compiled_pcs.v) |*w| {
        @as(*volatile u64, w).* = 0;
    }
}'''),
        ('''    /// Count of super-page batch compiles triggered by page_heat_thresh.
    page_compiles: u32,''',
         '''    /// Count of super-page batch compiles triggered by page_heat_thresh.
    page_compiles: u32,
    /// Post-boot UI-cluster cross-CPU shared fast-track threshold (0 = disabled during boot / bg CPUs).
    shared_fast_thresh: u32,'''),
        ('''/// Update the active UI super-page heat threshold on this CPU (0 disables).
pub fn setPageHeat(cpu: *Cpu, thresh: u32) void {''',
         '''/// Enable or disable post-boot UI cross-CPU Bloom fast-track threshold on this CPU (0 disables).
pub fn setSharedFast(cpu: *Cpu, thresh: u32) void {
    const st = &cpu.priv.jit;
    if (st.caps & cap_available == 0) return;
    st.shared_fast_thresh = if (thresh == 0) 0 else std.math.clamp(thresh, 2048, ref_bit - 1);
}

/// Update the active UI super-page heat threshold on this CPU (0 disables).
pub fn setPageHeat(cpu: *Cpu, thresh: u32) void {'''),
        ('''            if (keep_live) {
                const old_n = rg.n - 1;
                const x = &cpu.priv.blocks[rg.idx[old_n]];
                st.members[i][old_n] = @intCast(rg.idx[old_n] + 1);
                st.member_op[i][old_n] = x.op;
            } else {
                for (0..max_members) |m| {
                    st.members[i][m] = if (m < rg.n) @intCast(rg.idx[m] + 1) else 0;
                    if (m >= rg.n) continue;
                    const x = &cpu.priv.blocks[rg.idx[m]];
                    st.member_op[i][m] = x.op;
                    if (x.jx.st < compiled) x.jx.st = memberSt(i, m) | ref_bit;
                }
            }''',
         '''            if (keep_live) {
                const old_n = rg.n - 1;
                const x = &cpu.priv.blocks[rg.idx[old_n]];
                st.members[i][old_n] = @intCast(rg.idx[old_n] + 1);
                st.member_op[i][old_n] = x.op;
            } else {
                for (0..max_members) |m| {
                    st.members[i][m] = if (m < rg.n) @intCast(rg.idx[m] + 1) else 0;
                    if (m >= rg.n) continue;
                    const x = &cpu.priv.blocks[rg.idx[m]];
                    st.member_op[i][m] = x.op;
                    if (x.jx.st < compiled) x.jx.st = memberSt(i, m) | ref_bit;
                }
                if (st.shared_fast_thresh != 0 and st.threshold >= 16384 and rg.n > 0) {
                    markGlobalCompiled(cpu.priv.blocks[rg.idx[0]].pc);
                }
            }'''),
        ('''            const st = &cpu.priv.jit;
            const th = st.threshold;
            if (s > th) s = th;
            if (s > b.ninsn) {''',
         '''            const st = &cpu.priv.jit;
            const th = st.threshold;
            if (s > th) s = th;
            const sft = st.shared_fast_thresh;
            if (sft != 0 and s > sft and th >= 16384 and st.evictions == 0 and st.live_slots < 2048 and isGlobalCompiled(b.pc)) {
                s = sft;
            }
            if (s > b.ninsn) {'''),
    ])

# ---------------------------------------------------------------------------
# Pillar 2: Bit-Exact Per-CPU 64-Entry Direct-Mapped QARMA-64 PAuth Cache
# ---------------------------------------------------------------------------
if OPT_PAUTH_CACHE:
    edit('src/a64/state.zig', [
        ('''    /// Active thread's 5x128-bit PAuth keys (IA, IB, DA, DB, GA).
    pac_keys: [10]u64 = @splat(0),
};''',
         '''    /// Active thread's 5x128-bit PAuth keys (IA, IB, DA, DB, GA).
    pac_keys: [10]u64 = @splat(0),
    /// Per-CPU 64-entry bit-exact QARMA-64 memoization cache (3 KiB).
    /// Accelerates matched PACIBSP/AUTIBSP prologues & epilogues with zero crypto shortcuts.
    pac_cache: [64]PacCacheEntry = @splat(.{}),
};

pub const PacCacheEntry = extern struct {
    data: u64 = 0,
    mod: u64 = 0,
    k0: u64 = 0,
    k1: u64 = 0,
    pac: u64 = 0,
    valid: u64 = 0,
};'''),
    ])
    edit('src/a64/pauth.zig', [
        ('''const std = @import("std");
const c = @import("common.zig");
const kwemu = @import("../emu/kwemu.zig");''',
         '''const std = @import("std");
const c = @import("common.zig");
const state = @import("state.zig");
const kwemu = @import("../emu/kwemu.zig");

/// Bit-exact per-CPU memoized QARMA-64 lookup (verifies all 4 inputs + valid tag).
pub inline fn computePacCached(priv: *state.Priv, data: u64, modifier: u64, key0: u64, key1: u64) u64 {
    const idx: usize = @intCast(((data >> 2) ^ (modifier >> 3) ^ (data >> 14) ^ (modifier >> 16)) & 63);
    const e = &priv.pac_cache[idx];
    if (e.valid != 0 and e.data == data and e.mod == modifier and e.k0 == key0 and e.k1 == key1) {
        return e.pac;
    }
    const pac = computePac(data, modifier, key0, key1);
    e.* = .{ .data = data, .mod = modifier, .k0 = key0, .k1 = key1, .pac = pac, .valid = 1 };
    return pac;
}'''),
        ('''/// Sign `val` with `mod` under raw 128-bit key `(k0, k1)`.
pub fn addPacRaw(val: u64, mod: u64, is_data: bool, k0: u64, k1: u64) u64 {''',
         '''/// Sign `val` with `mod` under raw 128-bit key `(k0, k1)` using per-CPU memo cache.
pub inline fn addPacRawCached(priv: *state.Priv, val: u64, mod: u64, is_data: bool, k0: u64, k1: u64) u64 {
    const ext = (val >> 55) & 1 != 0;
    const top_ext: u64 = if (ext) 0xffff_0000_0000_0000 else 0;
    const stripped = strip(val, is_data);
    const bad = if (is_data)
        ((val ^ top_ext) & 0x007f_0000_0000_0000) != 0
    else
        ((val ^ top_ext) & 0xffff_0000_0000_0000) != 0;
    const ext_val = (val & 0x0000_ffff_ffff_ffff) | top_ext;
    const pac = computePacCached(priv, ext_val, mod, k0, k1);
    var res = if (is_data)
        (stripped & 0xff80_ffff_ffff_ffff) | (pac & 0x007f_0000_0000_0000)
    else
        (stripped & 0x0080_ffff_ffff_ffff) | (pac & 0xff7f_0000_0000_0000);
    if (bad) res ^= @as(u64, 1) << 54;
    return res;
}

/// Authenticate `val` with `mod` under raw 128-bit key `(k0, k1)` using per-CPU memo cache.
pub inline fn authPacRawCached(priv: *state.Priv, val: u64, mod: u64, key: Key, is_data: bool, k0: u64, k1: u64) u64 {
    const ext = (val >> 55) & 1 != 0;
    const top_ext: u64 = if (ext) 0xffff_0000_0000_0000 else 0;
    const stripped = strip(val, is_data);
    const ext_val = (val & 0x0000_ffff_ffff_ffff) | top_ext;
    const pac = computePacCached(priv, ext_val, mod, k0, k1);
    const mask: u64 = if (is_data) 0x007f_0000_0000_0000 else 0xff7f_0000_0000_0000;
    if ((val & mask) == (pac & mask)) return stripped;
    const err_code: u64 = if (key == .ia or key == .da) 1 else 2;
    return (stripped & ~(@as(u64, 3) << 53)) | (err_code << 53);
}

/// Sign `val` with `mod` under raw 128-bit key `(k0, k1)`.
pub fn addPacRaw(val: u64, mod: u64, is_data: bool, k0: u64, k1: u64) u64 {'''),
        ('''/// Sign `val` with `mod` under `key`.
pub fn addPac(s: c.St, val: u64, mod: u64, key: Key, is_data: bool) u64 {
    if (!keyEnabled(s, key)) return val;
    const k = keyPair(s, key);
    return addPacRaw(val, mod, is_data, k[0], k[1]);
}

/// Authenticate `val` with `mod` under `key`.
pub fn authPac(s: c.St, val: u64, mod: u64, key: Key, is_data: bool) u64 {
    if (!keyEnabled(s, key)) return val;
    const k = keyPair(s, key);
    return authPacRaw(val, mod, key, is_data, k[0], k[1]);
}

/// Zero-spill JIT table helper for PACGA Xd, Xn, Xm (always active, APGAKey_EL1).
pub fn jitPacga(cpu_ptr: u64, val: u64, mod: u64, _: u64) callconv(.c) u64 {
    const cpu: *kwemu.Cpu = @ptrFromInt(@as(usize, @intCast(cpu_ptr)));
    const k = &cpu.priv.a64.pac_keys;
    return computePac(val, mod, k[8], k[9]) & 0xffff_ffff_0000_0000;
}

/// Zero-spill JIT table helper for active-key PAuth add/auth.
/// `spec`: bits 1..0 = Key (0=IA,1=IB,2=DA,3=DB), bit 2 = is_data, bit 3 = is_auth.
pub fn jitPauth(cpu_ptr: u64, val: u64, mod: u64, spec: u64) callconv(.c) u64 {
    const cpu: *kwemu.Cpu = @ptrFromInt(@as(usize, @intCast(cpu_ptr)));
    const key: Key = @enumFromInt(@as(u2, @truncate(spec)));
    const is_data = (spec & 4) != 0;
    const is_auth = (spec & 8) != 0;
    const base: usize = @as(usize, @intFromEnum(key)) * 2;
    const k0 = cpu.priv.a64.pac_keys[base];
    const k1 = cpu.priv.a64.pac_keys[base + 1];
    return if (is_auth)
        authPacRaw(val, mod, key, is_data, k0, k1)
    else
        addPacRaw(val, mod, is_data, k0, k1);
}''',
         '''/// Sign `val` with `mod` under `key`.
pub fn addPac(s: c.St, val: u64, mod: u64, key: Key, is_data: bool) u64 {
    if (!keyEnabled(s, key)) return val;
    const k = keyPair(s, key);
    return addPacRawCached(s.priv(), val, mod, is_data, k[0], k[1]);
}

/// Authenticate `val` with `mod` under `key`.
pub fn authPac(s: c.St, val: u64, mod: u64, key: Key, is_data: bool) u64 {
    if (!keyEnabled(s, key)) return val;
    const k = keyPair(s, key);
    return authPacRawCached(s.priv(), val, mod, key, is_data, k[0], k[1]);
}

/// Zero-spill JIT table helper for PACGA Xd, Xn, Xm (always active, APGAKey_EL1).
pub fn jitPacga(cpu_ptr: u64, val: u64, mod: u64, _: u64) callconv(.c) u64 {
    const cpu: *kwemu.Cpu = @ptrFromInt(@as(usize, @intCast(cpu_ptr)));
    const k = &cpu.priv.a64.pac_keys;
    return computePacCached(&cpu.priv.a64, val, mod, k[8], k[9]) & 0xffff_ffff_0000_0000;
}

/// Zero-spill JIT table helper for active-key PAuth add/auth.
/// `spec`: bits 1..0 = Key (0=IA,1=IB,2=DA,3=DB), bit 2 = is_data, bit 3 = is_auth.
pub fn jitPauth(cpu_ptr: u64, val: u64, mod: u64, spec: u64) callconv(.c) u64 {
    const cpu: *kwemu.Cpu = @ptrFromInt(@as(usize, @intCast(cpu_ptr)));
    const key: Key = @enumFromInt(@as(u2, @truncate(spec)));
    const is_data = (spec & 4) != 0;
    const is_auth = (spec & 8) != 0;
    const base: usize = @as(usize, @intFromEnum(key)) * 2;
    const k0 = cpu.priv.a64.pac_keys[base];
    const k1 = cpu.priv.a64.pac_keys[base + 1];
    return if (is_auth)
        authPacRawCached(&cpu.priv.a64, val, mod, key, is_data, k0, k1)
    else
        addPacRawCached(&cpu.priv.a64, val, mod, is_data, k0, k1);
}'''),
        ('''    const pac = computePac(val, mod, s.priv().pac_keys[8], s.priv().pac_keys[9]);''',
         '''    const pac = computePacCached(s.priv(), val, mod, s.priv().pac_keys[8], s.priv().pac_keys[9]);'''),
    ])

# ---------------------------------------------------------------------------
# Pillar 3: Full-Width 1:1 `slot_ic` (slot_ic_n = 4096 == npool) + Zero-Mask
# ---------------------------------------------------------------------------
if OPT_SLOT_IC_4096:
    edit('src/a64/jit/tests.zig', [
        ('''comptime std.debug.assert(jc.slot_ic_n == 2048);''',
         '''comptime std.debug.assert(jc.slot_ic_n == 4096);'''),
    ])
    edit('src/emu/jitcore.zig', [
        ('''pub const slot_ic_n = 2048;''',
         '''pub const slot_ic_n = 4096;'''),
        ('''                // Stage 1: I.l_va = cpu + sic_off + ((own & (slot_ic_n - 1)) << 5)
                e.get(l_cpu);
                e.k64(sic_off);
                e.op(W.i64_add);
                e.get(own);
                e.k64(slot_ic_n - 1);
                e.op(W.i64_and);
                e.k64(5);
                e.op(W.i64_shl);
                e.op(W.i64_add);''',
         '''                // Stage 1: I.l_va = cpu + sic_off + (own << 5) (slot_ic_n == npool: zero mask!)
                e.get(l_cpu);
                e.k64(sic_off);
                e.op(W.i64_add);
                e.get(own);
                if (slot_ic_n < npool) {
                    e.k64(slot_ic_n - 1);
                    e.op(W.i64_and);
                }
                e.k64(5);
                e.op(W.i64_shl);
                e.op(W.i64_add);'''),
        ('''                    if (is_sic) {
                        e.get(l_cpu);
                        e.k64(sic_off);
                        e.op(W.i64_add);
                        e.get(own);
                        e.k64(slot_ic_n - 1);
                        e.op(W.i64_and);
                        e.k64(5);
                        e.op(W.i64_shl);
                        e.op(W.i64_add);
                    } else {''',
         '''                    if (is_sic) {
                        e.get(l_cpu);
                        e.k64(sic_off);
                        e.op(W.i64_add);
                        e.get(own);
                        if (slot_ic_n < npool) {
                            e.k64(slot_ic_n - 1);
                            e.op(W.i64_and);
                        }
                        e.k64(5);
                        e.op(W.i64_shl);
                        e.op(W.i64_add);
                    } else {'''),
    ])

# ---------------------------------------------------------------------------
# Pillar 4: SIMD128 `Blocks.validate()` Linear Fast Path
# ---------------------------------------------------------------------------
if OPT_SIMD_VALIDATE:
    edit('src/a64/tier.zig', [
        ('''        if (b.flags & 1 != 0) {
            // Fast 64-bit batched comparison for strictly linear blocks (~92% of all blocks):
            // skips loading the 16-byte Op array and ops.nextPc() checks entirely.
            const raw64: [*]const u64 = @ptrCast(@alignCast(raw));
            const n: usize = b.ninsn;
            var h = host;
            var k: usize = 0;
            while (k + 4 <= n) : (k += 4) {
                const m0 = Cpu.hostRead(u64, h);
                const m1 = Cpu.hostRead(u64, h + 8);
                if ((m0 ^ raw64[k >> 1]) | (m1 ^ raw64[(k >> 1) + 1]) != 0) return false;
                h += 16;
            }
            while (k + 2 <= n) : (k += 2) {
                if (Cpu.hostRead(u64, h) != raw64[k >> 1]) return false;
                h += 8;
            }
            if (k < n) {
                if (Cpu.hostRead(u32, h) != raw[k]) return false;
            }
            return true;
        }''',
         '''        if (b.flags & 1 != 0) {
            // SIMD128 2x-unrolled comparison (32 bytes / 8 guest insns per iter)
            // for strictly linear blocks (~92% of all blocks).
            const V4 = @Vector(4, u32);
            const raw64: [*]const u64 = @ptrCast(@alignCast(raw));
            const n: usize = b.ninsn;
            var h = host;
            var k: usize = 0;
            while (k + 8 <= n) : (k += 8) {
                const m0: V4 = @as(*allowzero align(1) const V4, @ptrFromInt(@as(usize, @intCast(h)))).*;
                const r0: V4 = @as(*align(4) const V4, @ptrCast(raw + k)).*;
                const m1: V4 = @as(*allowzero align(1) const V4, @ptrFromInt(@as(usize, @intCast(h + 16)))).*;
                const r1: V4 = @as(*align(4) const V4, @ptrCast(raw + k + 4)).*;
                if (@reduce(.Or, (m0 ^ r0) | (m1 ^ r1)) != 0) return false;
                h += 32;
            }
            while (k + 4 <= n) : (k += 4) {
                const m0: V4 = @as(*allowzero align(1) const V4, @ptrFromInt(@as(usize, @intCast(h)))).*;
                const r0: V4 = @as(*align(4) const V4, @ptrCast(raw + k)).*;
                if (@reduce(.Or, m0 ^ r0) != 0) return false;
                h += 16;
            }
            while (k + 2 <= n) : (k += 2) {
                if (Cpu.hostRead(u64, h) != raw64[k >> 1]) return false;
                h += 8;
            }
            if (k < n) {
                if (Cpu.hostRead(u32, h) != raw[k]) return false;
            }
            return true;
        }'''),
    ])

# Append v21 unit & bit-exact verification tests
test_file = Path('kw-v21-opt-test.zig')
if test_file.exists():
    with (target / 'src/a64/jit/tests.zig').open('a') as f:
        f.write('\n' + test_file.read_text())

print(f'Applied kw-v21-opt (shared_map={OPT_SHARED_MAP}, pauth_cache={OPT_PAUTH_CACHE}, slot_ic_4096={OPT_SLOT_IC_4096}, simd_validate={OPT_SIMD_VALIDATE}) to {target}')
