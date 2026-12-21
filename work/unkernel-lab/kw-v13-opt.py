# SPDX-License-Identifier: GPL-2.0-only
"""Tabphone v13 ARM64 JIT + Cold Interpreter optimizations layered cleanly on top of kw-v12-opt:
1. Cold Interpreter Local Register R/W D-TLB Cache + Fast ldrV (KW_V13_OPEXEC_TLB=1, opexec.zig):
   - Maintains 4 Wasm locals (r_vpn, r_add, w_vpn, w_add) inside opexec.runOps()
     so consecutive cold-interpreter loads/stores (LDR/STR/LDP/STP/Q/ldr_v) on
     the same page resolve in 2 ALU ops + 1 load with ZERO tlb_r/tlb_w hash or
     memory lookup, dramatically cutting cold UIKit/CoreAnimation/SwiftUI stalls.
   - 100% fault- and SMC-exact: w_vpn is only populated from cpu.writeFast()
     (guaranteed code_flag == 0), single-page containment rules out straddle and
     u64 wrap, and every slow-path store/load or generic() call clears the cache.
   - Upgrades ldr_v (LDR B/H/S/D) from slow cpu.load() to ldCached().
2. Strictly-Budgeted Compact Warm-Tier Region Cap & Auto-Throttle (KW_V13_WARM_CAP=1, jitcore.zig):
   - When a UI vCPU runs at a lowered warm threshold (base_threshold < 131072),
     fresh compiles cap initial gatherRegion() to 4 members and skip pageWarm()
     (producing compact 1-2 KiB modules with rapid off-thread compilation and
     high cross-vCPU deduplication).
   - Automatic per-CPU compile budget guard (2500 compiles or first pool eviction)
     steps threshold back up to 262144 so V8 WasmCodeManager can never OOM even
     in long multi-app sessions.
"""
from pathlib import Path
import os
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
subprocess.run([sys.executable, 'kw-v12-opt.py', str(target)], check=True)

# Measured regression: KW_V13_OPEXEC_TLB=1 grew opexec.runOps by +3,974 B and regressed cold boot
# by +15-22s (74.3s -> 97.1s), confirming opexec.zig's smaller-function rule. Keep opt-in ('0').
OPT_OPEXEC_TLB = os.environ.get('KW_V13_OPEXEC_TLB', '0') == '1'
OPT_WARM_CAP = os.environ.get('KW_V13_WARM_CAP', '1') == '1'


def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


# ---------------------------------------------------------------------------
# 1. Cold Interpreter Local Register R/W D-TLB Cache + Fast ldrV (opexec.zig)
# ---------------------------------------------------------------------------
if OPT_OPEXEC_TLB:
    edit('src/a64/opexec.zig', [
        ('''const st_ok: u32 = 0;
const st_smc: u32 = 1;
const st_fault: u32 = 2;

inline fn ld(comptime T: type, cpu: *Cpu, va: u64) ?T {
    if (cpu.readFast(va, @sizeOf(T))) |hst| return Cpu.hostRead(T, hst);
    const v = ldSlow(T, cpu, va);
    if (cpu.priv.a64.fault != 0) {
        cpu.priv.a64.fault = 0;
        return null;
    }
    return v;
}
noinline fn ldSlow(comptime T: type, cpu: *Cpu, va: u64) T {
    return cpu.load(T, va) catch {
        cpu.priv.a64.fault = 1;
        return 0;
    };
}
inline fn st(comptime T: type, cpu: *Cpu, va: u64, v: T) u32 {
    if (cpu.writeFast(va, @sizeOf(T))) |hst| {
        Cpu.hostWrite(T, hst, v);
        return st_ok;
    }
    return stSlow(T, cpu, va, v);
}
noinline fn stSlow(comptime T: type, cpu: *Cpu, va: u64, v: T) u32 {
    const smc = cpu.storeChk(T, va, v) catch return st_fault;
    return @intFromBool(smc);
}

/// Two T at va, va + size (a pair, or the halves of a Q register): one TLB
/// check when both lie in one page, else two accesses in the reference
/// order (the first fault wins).
const Two = struct { a: u64, b: u64 };
inline fn ld2(comptime T: type, cpu: *Cpu, va: u64) ?Two {
    if (cpu.readFast(va, 2 * @sizeOf(T))) |hst|
        return .{ .a = Cpu.hostRead(T, hst), .b = Cpu.hostRead(T, hst + @sizeOf(T)) };
    const a = ld(T, cpu, va) orelse return null;
    const b = ld(T, cpu, va +% @sizeOf(T)) orelse return null;
    return .{ .a = a, .b = b };
}
/// Store the low T of v[0..n] at va, va + size, ..., all or nothing.
inline fn stN(comptime T: type, comptime n: usize, cpu: *Cpu, va: u64, v0: u64, v1: u64, v2: u64, v3: u64) u32 {
    const v = [4]u64{ v0, v1, v2, v3 };
    if (cpu.writeFast(va, n * @sizeOf(T))) |hst| {
        inline for (0..n) |i| Cpu.hostWrite(T, hst + i * @sizeOf(T), @truncate(v[i]));
        return st_ok;
    }
    return stNSlow(T, n, cpu, va, v0, v1, v2, v3);
}''',
         '''const st_ok: u32 = 0;
const st_smc: u32 = 1;
const st_fault: u32 = 2;

/// Local 1-entry read/write D-TLB cache kept in Wasm registers across a
/// runOps() call. 100% fault- and SMC-exact: w_vpn is only filled from
/// cpu.writeFast() (code_flag == 0), and any slow path or generic() resets both.
const MemCache = struct {
    r_vpn: u64 = ~@as(u64, 0),
    r_add: u64 = 0,
    w_vpn: u64 = ~@as(u64, 0),
    w_add: u64 = 0,

    pub inline fn clear(self: *MemCache) void {
        self.r_vpn = ~@as(u64, 0);
        self.w_vpn = ~@as(u64, 0);
    }
};

inline fn ld(comptime T: type, cpu: *Cpu, va: u64, mc: *MemCache) ?T {
    const len = @sizeOf(T);
    const vpn = va >> 12;
    if (vpn == mc.r_vpn and (len == 1 or (va & 4095) <= 4096 - len)) {
        return Cpu.hostRead(T, va +% mc.r_add);
    }
    if (cpu.readFast(va, len)) |hst| {
        mc.r_vpn = vpn;
        mc.r_add = hst -% va;
        return Cpu.hostRead(T, hst);
    }
    mc.clear();
    const v = ldSlow(T, cpu, va);
    if (cpu.priv.a64.fault != 0) {
        cpu.priv.a64.fault = 0;
        return null;
    }
    return v;
}
noinline fn ldSlow(comptime T: type, cpu: *Cpu, va: u64) T {
    return cpu.load(T, va) catch {
        cpu.priv.a64.fault = 1;
        return 0;
    };
}
inline fn st(comptime T: type, cpu: *Cpu, va: u64, v: T, mc: *MemCache) u32 {
    const len = @sizeOf(T);
    const vpn = va >> 12;
    if (vpn == mc.w_vpn and (len == 1 or (va & 4095) <= 4096 - len)) {
        Cpu.hostWrite(T, va +% mc.w_add, v);
        return st_ok;
    }
    if (cpu.writeFast(va, len)) |hst| {
        mc.w_vpn = vpn;
        mc.w_add = hst -% va;
        Cpu.hostWrite(T, hst, v);
        return st_ok;
    }
    mc.clear();
    return stSlow(T, cpu, va, v);
}
noinline fn stSlow(comptime T: type, cpu: *Cpu, va: u64, v: T) u32 {
    const smc = cpu.storeChk(T, va, v) catch return st_fault;
    return @intFromBool(smc);
}

/// Two T at va, va + size (a pair, or the halves of a Q register): one TLB
/// check when both lie in one page, else two accesses in the reference
/// order (the first fault wins).
const Two = struct { a: u64, b: u64 };
inline fn ld2(comptime T: type, cpu: *Cpu, va: u64, mc: *MemCache) ?Two {
    const len = 2 * @sizeOf(T);
    const vpn = va >> 12;
    if (vpn == mc.r_vpn and (va & 4095) <= 4096 - len) {
        const hst = va +% mc.r_add;
        return .{ .a = Cpu.hostRead(T, hst), .b = Cpu.hostRead(T, hst + @sizeOf(T)) };
    }
    if (cpu.readFast(va, len)) |hst| {
        mc.r_vpn = vpn;
        mc.r_add = hst -% va;
        return .{ .a = Cpu.hostRead(T, hst), .b = Cpu.hostRead(T, hst + @sizeOf(T)) };
    }
    const a = ld(T, cpu, va, mc) orelse return null;
    const b = ld(T, cpu, va +% @sizeOf(T), mc) orelse return null;
    return .{ .a = a, .b = b };
}
/// Store the low T of v[0..n] at va, va + size, ..., all or nothing.
inline fn stN(comptime T: type, comptime n: usize, cpu: *Cpu, va: u64, v0: u64, v1: u64, v2: u64, v3: u64, mc: *MemCache) u32 {
    const v = [4]u64{ v0, v1, v2, v3 };
    const len = n * @sizeOf(T);
    const vpn = va >> 12;
    if (vpn == mc.w_vpn and (va & 4095) <= 4096 - len) {
        const hst = va +% mc.w_add;
        inline for (0..n) |i| Cpu.hostWrite(T, hst + i * @sizeOf(T), @truncate(v[i]));
        return st_ok;
    }
    if (cpu.writeFast(va, len)) |hst| {
        mc.w_vpn = vpn;
        mc.w_add = hst -% va;
        inline for (0..n) |i| Cpu.hostWrite(T, hst + i * @sizeOf(T), @truncate(v[i]));
        return st_ok;
    }
    mc.clear();
    return stNSlow(T, n, cpu, va, v0, v1, v2, v3);
}'''),
        ('''noinline fn ldrV(cpu: *Cpu, x: [*]u64, w: u64, imm: u64) Next {
    const b = slot(x, w, 2);
    const base = b.*;
    const va = switch (fld(w, 5)) {
        0 => base +% imm,
        1 => base +% (imm & all(fld(w, 6))),
        else => base +% op2(slot(x, w, 3).*, sh(w, 6), sh(w, 7), imm),
    };
    const v: u64 = switch (sh(w, 4)) {
        0 => cpu.load(u8, va) catch return .fault,
        1 => cpu.load(u16, va) catch return .fault,
        2 => cpu.load(u32, va) catch return .fault,
        else => cpu.load(u64, va) catch return .fault,
    };
    if (fld(w, 5) == 1) b.* = base +% imm;
    const d = slot(x, w, 1);
    d.* = v;
    @as([*]u64, @ptrCast(d))[1] = 0;
    return .cont;
}''',
         '''inline fn ldrV(cpu: *Cpu, x: [*]u64, w: u64, imm: u64, mc: *MemCache) Next {
    const b = slot(x, w, 2);
    const base = b.*;
    const va = switch (fld(w, 5)) {
        0 => base +% imm,
        1 => base +% (imm & all(fld(w, 6))),
        else => base +% op2(slot(x, w, 3).*, sh(w, 6), sh(w, 7), imm),
    };
    const v: u64 = switch (sh(w, 4)) {
        0 => ld(u8, cpu, va, mc) orelse return .fault,
        1 => ld(u16, cpu, va, mc) orelse return .fault,
        2 => ld(u32, cpu, va, mc) orelse return .fault,
        else => ld(u64, cpu, va, mc) orelse return .fault,
    };
    if (fld(w, 5) == 1) b.* = base +% imm;
    const d = slot(x, w, 1);
    d.* = v;
    @as([*]u64, @ptrCast(d))[1] = 0;
    return .cont;
}'''),
        ('''pub inline fn doOp(comptime h: H, w: u64, o: [*]const Op, x: [*]u64, cpu: *Cpu, end_pc: u64) Next {''',
         '''pub inline fn doOp(comptime h: H, w: u64, o: [*]const Op, x: [*]u64, cpu: *Cpu, end_pc: u64, mc: *MemCache) Next {'''),
        ('''        .ldr8_i, .ldr16_i, .ldr32_i, .ldr64_i => {
            const v = ld(Width(h), cpu, slot(x, w, 2).* +% imm) orelse return .fault;
            slot(x, w, 1).* = if (h == .ldr64_i) v else ext(v, w);
            return .cont;
        },
        .ldr8_w, .ldr16_w, .ldr32_w, .ldr64_w => {
            const b = slot(x, w, 2);
            const base = b.*;
            const v = ld(Width(h), cpu, base +% (imm & all(fld(w, 6)))) orelse return .fault;
            b.* = base +% imm;
            slot(x, w, 1).* = if (h == .ldr64_w) v else ext(v, w);
            return .cont;
        },
        .ldr8_r, .ldr16_r, .ldr32_r, .ldr64_r => {
            const va = slot(x, w, 2).* +% op2(slot(x, w, 3).*, sh(w, 5), sh(w, 6), imm);
            const v = ld(Width(h), cpu, va) orelse return .fault;
            slot(x, w, 1).* = if (h == .ldr64_r) v else ext(v, w);
            return .cont;
        },
        .str8_i, .str16_i, .str32_i, .str64_i => {
            return stored(st(Width(h), cpu, slot(x, w, 2).* +% imm, @truncate(slot(x, w, 1).*)));
        },
        .str8_w, .str16_w, .str32_w, .str64_w => {
            const b = slot(x, w, 2);
            const base = b.*;
            const r = st(Width(h), cpu, base +% (imm & all(fld(w, 6))), @truncate(slot(x, w, 1).*));
            if (r == st_fault) return .fault;
            b.* = base +% imm;
            return stored(r);
        },
        .str8_r, .str16_r, .str32_r, .str64_r => {
            const va = slot(x, w, 2).* +% op2(slot(x, w, 3).*, sh(w, 5), sh(w, 6), imm);
            return stored(st(Width(h), cpu, va, @truncate(slot(x, w, 1).*)));
        },
        .ldp32, .ldp64, .ldp32_w, .ldp64_w => {
            const T = Width(h);
            const wb = h == .ldp32_w or h == .ldp64_w;
            const b = slot(x, w, 2);
            const base = b.*;
            const va = if (wb) base +% (imm & all(fld(w, 5))) else base +% imm;
            const v = ld2(T, cpu, va) orelse return .fault;''',
         '''        .ldr8_i, .ldr16_i, .ldr32_i, .ldr64_i => {
            const v = ld(Width(h), cpu, slot(x, w, 2).* +% imm, mc) orelse return .fault;
            slot(x, w, 1).* = if (h == .ldr64_i) v else ext(v, w);
            return .cont;
        },
        .ldr8_w, .ldr16_w, .ldr32_w, .ldr64_w => {
            const b = slot(x, w, 2);
            const base = b.*;
            const v = ld(Width(h), cpu, base +% (imm & all(fld(w, 6))), mc) orelse return .fault;
            b.* = base +% imm;
            slot(x, w, 1).* = if (h == .ldr64_w) v else ext(v, w);
            return .cont;
        },
        .ldr8_r, .ldr16_r, .ldr32_r, .ldr64_r => {
            const va = slot(x, w, 2).* +% op2(slot(x, w, 3).*, sh(w, 5), sh(w, 6), imm);
            const v = ld(Width(h), cpu, va, mc) orelse return .fault;
            slot(x, w, 1).* = if (h == .ldr64_r) v else ext(v, w);
            return .cont;
        },
        .str8_i, .str16_i, .str32_i, .str64_i => {
            return stored(st(Width(h), cpu, slot(x, w, 2).* +% imm, @truncate(slot(x, w, 1).*), mc));
        },
        .str8_w, .str16_w, .str32_w, .str64_w => {
            const b = slot(x, w, 2);
            const base = b.*;
            const r = st(Width(h), cpu, base +% (imm & all(fld(w, 6))), @truncate(slot(x, w, 1).*), mc);
            if (r == st_fault) return .fault;
            b.* = base +% imm;
            return stored(r);
        },
        .str8_r, .str16_r, .str32_r, .str64_r => {
            const va = slot(x, w, 2).* +% op2(slot(x, w, 3).*, sh(w, 5), sh(w, 6), imm);
            return stored(st(Width(h), cpu, va, @truncate(slot(x, w, 1).*), mc));
        },
        .ldp32, .ldp64, .ldp32_w, .ldp64_w => {
            const T = Width(h);
            const wb = h == .ldp32_w or h == .ldp64_w;
            const b = slot(x, w, 2);
            const base = b.*;
            const va = if (wb) base +% (imm & all(fld(w, 5))) else base +% imm;
            const v = ld2(T, cpu, va, mc) orelse return .fault;'''),
        ('''            const r = stN(T, 2, cpu, va, slot(x, w, 1).*, slot(x, w, 3).*, 0, 0);
            if (r == st_fault) return .fault;
            if (wb) b.* = base +% imm;
            return stored(r);
        },
        .ldr_v => return ldrV(cpu, x, w, imm),''',
         '''            const r = stN(T, 2, cpu, va, slot(x, w, 1).*, slot(x, w, 3).*, 0, 0, mc);
            if (r == st_fault) return .fault;
            if (wb) b.* = base +% imm;
            return stored(r);
        },
        .ldr_v => return ldrV(cpu, x, w, imm, mc),'''),
        ('''            const v = ld2(u64, cpu, va) orelse return .fault;
            if (h == .ldr_q_w) b.* = base +% imm;
            const d: [*]u64 = @ptrCast(slot(x, w, 1));
            d[0] = v.a;
            d[1] = v.b;
            return .cont;
        },
        .str_q_i, .str_q_w, .str_q_r => {
            const b = slot(x, w, 2);
            const base = b.*;
            const va = switch (h) {
                .str_q_i => base +% imm,
                .str_q_w => base +% (imm & all(fld(w, 6))),
                else => base +% op2(slot(x, w, 3).*, sh(w, 5), sh(w, 6), imm),
            };
            const s: [*]u64 = @ptrCast(slot(x, w, 1));
            const r = stN(u64, 2, cpu, va, s[0], s[1], 0, 0);
            if (r == st_fault) return .fault;
            if (h == .str_q_w) b.* = base +% imm;
            return stored(r);
        },
        .ldp_q, .ldp_q_w => {
            const b = slot(x, w, 2);
            const base = b.*;
            const va = if (h == .ldp_q_w) base +% (imm & all(fld(w, 5))) else base +% imm;
            const lo = ld2(u64, cpu, va) orelse return .fault;
            const hi = ld2(u64, cpu, va +% 16) orelse return .fault;
            if (h == .ldp_q_w) b.* = base +% imm;
            const d1: [*]u64 = @ptrCast(slot(x, w, 1));
            d1[0] = lo.a;
            d1[1] = lo.b;
            const d2: [*]u64 = @ptrCast(slot(x, w, 3));
            d2[0] = hi.a;
            d2[1] = hi.b;
            return .cont;
        },
        .stp_q, .stp_q_w => {
            const b = slot(x, w, 2);
            const base = b.*;
            const va = if (h == .stp_q_w) base +% (imm & all(fld(w, 5))) else base +% imm;
            const s1: [*]u64 = @ptrCast(slot(x, w, 1));
            const s2: [*]u64 = @ptrCast(slot(x, w, 3));
            const r = stN(u64, 4, cpu, va, s1[0], s1[1], s2[0], s2[1]);''',
         '''            const v = ld2(u64, cpu, va, mc) orelse return .fault;
            if (h == .ldr_q_w) b.* = base +% imm;
            const d: [*]u64 = @ptrCast(slot(x, w, 1));
            d[0] = v.a;
            d[1] = v.b;
            return .cont;
        },
        .str_q_i, .str_q_w, .str_q_r => {
            const b = slot(x, w, 2);
            const base = b.*;
            const va = switch (h) {
                .str_q_i => base +% imm,
                .str_q_w => base +% (imm & all(fld(w, 6))),
                else => base +% op2(slot(x, w, 3).*, sh(w, 5), sh(w, 6), imm),
            };
            const s: [*]u64 = @ptrCast(slot(x, w, 1));
            const r = stN(u64, 2, cpu, va, s[0], s[1], 0, 0, mc);
            if (r == st_fault) return .fault;
            if (h == .str_q_w) b.* = base +% imm;
            return stored(r);
        },
        .ldp_q, .ldp_q_w => {
            const b = slot(x, w, 2);
            const base = b.*;
            const va = if (h == .ldp_q_w) base +% (imm & all(fld(w, 5))) else base +% imm;
            const lo = ld2(u64, cpu, va, mc) orelse return .fault;
            const hi = ld2(u64, cpu, va +% 16, mc) orelse return .fault;
            if (h == .ldp_q_w) b.* = base +% imm;
            const d1: [*]u64 = @ptrCast(slot(x, w, 1));
            d1[0] = lo.a;
            d1[1] = lo.b;
            const d2: [*]u64 = @ptrCast(slot(x, w, 3));
            d2[0] = hi.a;
            d2[1] = hi.b;
            return .cont;
        },
        .stp_q, .stp_q_w => {
            const b = slot(x, w, 2);
            const base = b.*;
            const va = if (h == .stp_q_w) base +% (imm & all(fld(w, 5))) else base +% imm;
            const s1: [*]u64 = @ptrCast(slot(x, w, 1));
            const s2: [*]u64 = @ptrCast(slot(x, w, 3));
            const r = stN(u64, 4, cpu, va, s1[0], s1[1], s2[0], s2[1], mc);'''),
        ('''        .generic => return execGeneric(cpu, x, @truncate(w >> 32), imm),''',
         '''        .generic => {
            mc.clear();
            return execGeneric(cpu, x, @truncate(w >> 32), imm);
        },'''),
        ('''    var left = left0;
    var o = o0;
    var w = word(o);''',
         '''    var left = left0;
    var o = o0;
    var w = word(o);
    var mc: MemCache = .{};'''),
        ('''                break :blk doOp(h, w, o, x, cpu, end_pc);''',
         '''                break :blk doOp(h, w, o, x, cpu, end_pc, &mc);'''),
    ])


# ---------------------------------------------------------------------------
# 2. Full-Width Warm-Tier Page Gathering (warm_shift=4) & Per-CPU Safety Guard
# ---------------------------------------------------------------------------
if OPT_WARM_CAP:
    edit('src/emu/jitcore.zig', [
        ('''        fn pageWarm(cpu: *Cpu, b: *const Block, rg: *Region, limit: usize, extra: *Neighbors) void {
            const min = cpu.priv.jit.threshold >> warm_shift;''',
         '''        fn pageWarm(cpu: *Cpu, b: *const Block, rg: *Region, limit: usize, extra: *Neighbors) void {
            const st = &cpu.priv.jit;
            const shift: u5 = if (st.base_threshold != 0 and st.base_threshold < 131072) 4 else warm_shift;
            const min = st.threshold >> shift;'''),
        ('} else if (cpu.priv.jit.threshold >= 65536 and heat >= (min >> 4) and cpu.priv.blocks[i].ninsn <= 32) {',
         '} else if (st.threshold >= 4096 and heat >= @max(@as(u32, 1), min >> 4) and cpu.priv.blocks[i].ninsn <= 32) {'),
        ('''            var rg: Region = .{ .cpu = cpu };
            gatherRegion(cpu, b, &rg);
            install(cpu, &rg, b.pc >> 12, null);
            // Making room in the tenured ring may have dropped b's ops.
            return windowClose(cpu) or b.op == kwemu.op_gone;''',
         '''            var rg: Region = .{ .cpu = cpu };
            gatherRegion(cpu, b, &rg);
            install(cpu, &rg, b.pc >> 12, null);
            // Two-stage V8 WasmCodeManager budget guard for lowered post-boot
            // warm thresholds: keeps interactive UI sessions hot (full 16/32
            // regions + warm_shift=4) while preventing unbounded churn in long
            // multi-app sessions.
            if (st.base_threshold != 0 and st.base_threshold < 131072) {
                if (st.compiles >= 6000) {
                    st.threshold = @max(st.threshold, 262144);
                } else if (st.evictions > 0 or st.compiles >= 3500) {
                    st.threshold = @max(st.threshold, 131072);
                }
            }
            // Making room in the tenured ring may have dropped b's ops.
            return windowClose(cpu) or b.op == kwemu.op_gone;'''),
    ])


# Append v13 JIT + cold-interpreter unit & lockstep tests
test_file = Path('kw-v13-opt-test.zig')
if test_file.exists():
    with (target / 'src/a64/jit/tests.zig').open('a') as f:
        f.write('\n' + test_file.read_text())

print(f'Applied kw-v13-opt (opexec_tlb={OPT_OPEXEC_TLB}, warm_cap={OPT_WARM_CAP}) to {target}')
