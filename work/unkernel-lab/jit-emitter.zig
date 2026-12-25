// SPDX-License-Identifier: GPL-2.0-or-later
//! Off-vCPU region emitter (LAB_OFFVCPU_EMIT=1). kw-v26-emitter.py copies this
//! file to src/ of a kwemu tree, where it is built twice:
//!  - into the engine, which only calls `write`: a vCPU that compiles a region
//!    sends the host the region itself instead of its module;
//!  - as the root of jit-emitter.wasm, which runs in a host worker: `emit`
//!    turns that descriptor into the very bytes the vCPU would have emitted.
//!
//! Emission (jitcore.zig, emitModuleEx) is a pure function of what `write`
//! copies: the members in order (pc, end_pc, counts, decoded ops), the host's
//! caps, chaining, the enabled ISA features, and whether the region is closed.
//! Op numbers, host addresses, generations and the pool slot never reach the
//! code. Two things did tie it to the vCPU:
//!  - compiled code calls five engine functions by table index. The indices
//!    belong to the engine's link, so the descriptor carries them;
//!  - the ops lie in a ring that the vCPU reuses as soon as it runs on, so a
//!    worker cannot read them there. The one gathering copy replaces the write
//!    of the module, and the host's copy of the descriptor that of the module.
//!
//! Descriptor (little-endian): Header, n Members, then the ops of member 0, 1,
//! ... (16 bytes each). It is written straight into the emitter's op arena, so
//! `emit` reads it in place.

const kwemu = @import("emu/kwemu.zig");
const jc = @import("emu/jitcore.zig");
const jit = @import("a64/jit/emit.zig");
const tier = @import("a64/tier.zig");
const opexec = @import("a64/opexec.zig");
const pauth = @import("a64/pauth.zig");
const Op = jit.Op;

pub const is_root = @import("root") == @This();
pub const panic = @import("std").debug.no_panic;

const magic: u32 = 0x3252_4a4b; // "KJR2"
/// kw-v26-emitter.py writes the hash of the source tree here: engine and
/// emitter must come from one build.
const src_stamp: u32 = 0;
const stamp = src_stamp ^ (@as(u32, @intFromBool(kwemu.stats_on)) | @as(u32, @intFromBool(tier.multi_cpu)) << 1);

/// The engine functions that compiled code calls (`Emit.callTable`).
const calls = .{ &opexec.jitFp, &opexec.jitGeneric, &opexec.jitAtomicPair, &pauth.jitPauth, &pauth.jitPacga };

const Header = extern struct {
    magic: u32,
    stamp: u32,
    caps: u32,
    n: u16,
    /// 1: closed (`Emit.closed`), 2: chaining (`State.chain`).
    flags: u16,
    isa: u64,
    /// The engine's table indices of `calls`.
    calls: [6]u32,
};
const Member = extern struct {
    pc: u64,
    end_pc: u64,
    n: u16,
    ninsn: u16,
    _pad: [3]u32 = @splat(0),
};
const head_slots = @sizeOf(Header) / @sizeOf(Op);
const member_slots = @sizeOf(Member) / @sizeOf(Op);
const max_ops = tier.max_block + 1;
const max_len = @sizeOf(Op) * (head_slots + jc.max_members * (member_slots + max_ops));

comptime {
    const assert = @import("std").debug.assert;
    assert(@sizeOf(Header) == 48 and @sizeOf(Member) == 32);
    assert(max_len <= jc.buf_size);
}

/// Engine: write region `rg` to `to` (the emit buffer); returns its length.
/// Volatile, as in `tenure`: the kernel's object must not import memcpy.
pub fn write(rg: *const jc.Region, closed: bool, to: *[jc.buf_size]u8) usize {
    const from = rg.cpu;
    var index: [6]u32 = @splat(0);
    inline for (calls, 0..) |f, i| index[i] = @intCast(@intFromPtr(f));
    @as(*align(1) volatile Header, @ptrCast(to)).* = .{
        .magic = magic,
        .stamp = stamp,
        .caps = from.priv.jit.caps,
        .n = @intCast(rg.n),
        .flags = @as(u16, @intFromBool(closed)) | @as(u16, @intFromBool(from.priv.jit.chain)) << 1,
        .isa = from.priv.a64.isa,
        .calls = index,
    };
    const slots: [*]align(1) volatile kwemu.Slot = @ptrCast(to);
    var at: usize = head_slots + rg.n * member_slots;
    for (0..rg.n) |m| {
        const b = rg.block(m);
        @as(*align(1) volatile Member, @ptrCast(&slots[head_slots + m * member_slots])).* =
            .{ .pc = b.pc, .end_pc = b.end_pc, .n = b.n, .ninsn = b.ninsn };
        const src: [*]const volatile kwemu.Slot = @ptrCast(jit.ops(from, b).ptr);
        for (0..b.n) |i| slots[at + i] = src[i];
        at += b.n;
    }
    return at * @sizeOf(Op);
}

// ---- jit-emitter.wasm -----------------------------------------------------------

pub var cpu: kwemu.Cpu = undefined;
/// Room for any region: the vCPU has already recorded its members, so the
/// emitter cannot drop some as `install` does when its 63.5 KiB overflow.
pub var out: [4 << 20]u8 = undefined;
var unknown_call = false;

fn header() *const Header {
    return @ptrCast(&cpu.priv.ops);
}

/// The engine's table index of the function at index `f` here.
pub fn callIndex(f: u64) u64 {
    inline for (calls, 0..) |g, i| {
        if (f == @intFromPtr(g)) return header().calls[i];
    }
    unknown_call = true;
    return 0;
}

/// Turn the `len` bytes at `input()` into a module at `output()`; returns its
/// length, or 0 for a descriptor that is damaged or from another build.
fn emit(len: u32) callconv(.c) u32 {
    const h = header();
    if (len < @sizeOf(Header) or len > max_len or h.magic != magic or h.stamp != stamp) return 0;
    if (h.n == 0 or h.n > jc.max_members) return 0;
    const slots = cpu.opArena(Op);
    var at: usize = head_slots + @as(usize, h.n) * member_slots;
    if (at * @sizeOf(Op) > len) return 0;
    var rg: jc.Region = .{ .cpu = &cpu, .n = h.n };
    for (0..h.n) |i| {
        const m: *const Member = @ptrCast(&slots[head_slots + i * member_slots]);
        if (m.n == 0 or m.n > max_ops or (at + m.n) * @sizeOf(Op) > len) return 0;
        for (slots[at..][0..m.n]) |*o| {
            if (@as(*const u8, @ptrCast(o)).* >= @typeInfo(@TypeOf(o.h)).@"enum".fields.len) return 0;
        }
        cpu.priv.blocks[i] = .{ .pc = m.pc, .tgen = 0, .host = 0, .end_pc = m.end_pc, .op = @intCast(at), .n = m.n, .ninsn = m.ninsn, .mask = 0 };
        rg.idx[i] = @intCast(i);
        at += m.n;
    }
    if (at * @sizeOf(Op) != len) return 0;
    cpu.priv.nursery = at; // op numbers below it are plain indices
    // As `askHost` derives them.
    const on = h.caps & jc.cap_available != 0;
    jc.table_ok = on and h.caps & jc.cap_table != 0;
    jc.simd_ok = on and h.caps & jc.cap_simd != 0;
    jc.fma_ok = jc.simd_ok and h.caps & jc.cap_fma != 0;
    cpu.priv.jit.caps = h.caps;
    cpu.priv.jit.chain = h.flags & 2 != 0;
    cpu.priv.a64.isa = h.isa;
    unknown_call = false;
    const b = &cpu.priv.blocks[0];
    var limit: usize = b.n;
    const n = jit.C.emitModuleEx(&cpu, b, if (h.n > 1) &rg else null, &limit, h.flags & 1 != 0) catch return 0;
    return if (unknown_call) 0 else @intCast(n);
}

fn input() callconv(.c) u32 {
    return @intCast(@intFromPtr(&cpu.priv.ops));
}
fn output() callconv(.c) u32 {
    return @intCast(@intFromPtr(&out));
}
/// What `Header.stamp` must be.
fn build() callconv(.c) u32 {
    return stamp;
}

comptime {
    if (is_root) {
        @export(&emit, .{ .name = "emit" });
        @export(&input, .{ .name = "input" });
        @export(&output, .{ .name = "output" });
        @export(&build, .{ .name = "stamp" });
    }
}
