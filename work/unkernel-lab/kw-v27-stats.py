# SPDX-License-Identifier: GPL-2.0-only
"""Diagnostic-only v26stats. In a scratch copy of the pinned vendor + lab patches:

  python3 kw-v26-opt.py ../v26stats
  python3 kw-v26-baseline.py ../v26stats
  python3 kw-v26-emitter.py ../v26stats
  python3 kw-v27-stats.py ../v26stats
  cd ../v26stats
  zig build -Dkwemu-jit=true -Dkwemu-jit-threshold=262144 -Dkwemu-atomics=true -Dkwemu-stats=true

Use this libkwemu.a for KWEMU_SMP with the usual v26 Linux patch. Lower and
pair its own jit-emitter.wasm. Name the linked SMP kernel engine-v26stats.wasm
and save its SHA-256 hex digest in engine-v26stats.wasm.sha256. With the
other v26 lab flags unchanged, run
  LAB_ENGINE=v26stats LAB_JIT_BUDGET=262144 LAB_TELEMETRY=1 node bench-fps-v27.mjs
The benchmark reads the original kw_debug_stats ABI. The release build never runs this
patch. Even in this tree the extra code is conditional on kwemu.stats_on.

The SDK's 1269 words stay put. Keep upstream Ax (never, countdown, tails,
handbacks), Ar (resets, dec_gone/changed/host, dec_evict) and Gx (progress).
New words are hb[163..171] and op_hist[100..119], read by v26Stats in the
benchmark. Rates use deltas of the aggregate retired count, never an average
of per-CPU ratios. No PCs, raw instructions or extra host imports are needed.
"""
import hashlib
from pathlib import Path
import re
import sys


def apply(tree):
    files = {}

    def edit(path, old, new):
        if path not in files:
            files[path] = (tree / path).read_text()
        if files[path].count(old) != 1:
            raise ValueError(f'Expected one v26 anchor in {path}: {old[:90]!r}')
        files[path] = files[path].replace(old, new)

    core = 'src/emu/kwemu.zig'
    jit = 'src/emu/jitcore.zig'
    tier = 'src/a64/tier.zig'
    op = 'src/a64/opexec.zig'
    emitter = 'src/jit-emitter.zig'
    if not (tree / 'src/emu/kwv26.zig').is_file() or not (tree / emitter).is_file():
        raise ValueError('Apply kw-v26-opt.py and kw-v26-emitter.py first in a scratch tree')

    # A private per-vCPU pending BL target. Only accept a straight-line RET
    # within 24 instructions. Invalidate across run boundaries and branches.
    # This is a conservative dynamic count, including folded same-page BLs.
    edit(core, '    a64: a64_state.Priv,', '''    a64: a64_state.Priv,
    v27_target: if (stats_on) u64 else extern struct {},''')
    edit('src/a64/ops.zig', '0, 2 => ends(mk(.br, 0, xz(c.rn(inst)),',
         '0, 2 => ends(mk(.br, @intFromBool(@import("kwemu_options").stats and bit(inst, 22)), xz(c.rn(inst)),')
    edit(jit, '    pub const v2_xfer = 2;', '''    pub const v2_xfer = 2;
    pub const stubs = 3;
    pub const jit_fp = 4;
    pub const tlb_handbacks = 5;
    pub const bl = 6;
    pub const small_leaf = 7;
    pub const indirect = 8;
    pub const returns = 9;
    pub const version = 10;
    pub const never_passes = 11;''')
    # A stub *executed*, not a compile probe (cpu=0) or an unrelated
    # handback at op zero. A chain may have reached the stub.
    edit(tier, '                const ret = jc.enter(cpu, blk, x, jl);', '''                if (kwemu.stats_on) cpu.priv.jit.last_stub = std.math.maxInt(u32);
                const ret = jc.enter(cpu, blk, x, jl);
                if (kwemu.stats_on and cpu.priv.jit.last_stub != std.math.maxInt(u32))
                    cpu.priv.stats.jit.hb[jc.Cx.base + jc.Cx.stubs] += 1;''')
    marker = '    if (g != .fp and g != .simd_arith) return jitGeneric(x, cpu, raw, pc);'
    edit(op, marker, marker + '\n    if (kwemu.stats_on) cp.priv.stats.jit.hb[tierCx.base + tierCx.jit_fp] += 1;')
    edit(jit, '''                e.handBack(k, pc);
                e.close();
                if (save_vpn)''', '''                if (kwemu.stats_on) e.statCx(Cx.tlb_handbacks);
                e.handBack(k, pc);
                e.close();
                if (save_vpn)''')
    edit(tier, '    const start = cpu.budget;', '''    if (kwemu.stats_on) cpu.priv.v27_target = 0;
    const start = cpu.budget;''')
    # The upstream histogram uses charged block length, even for side exits.
    # Use countOp's actual interpreted-op delta, including fused operations.
    # ready() has already subtracted one pass. Split self-loops at boundaries.
    edit(tier, '        const r = opexec.runOps(o, x, cpu, blk.end_pc, blk.pc, blk.ninsn, cap);', '''        const prior = if (kwemu.stats_on) cpu.priv.stats.jit.hb_gen[Ax.countdown] else 0;
        const r = opexec.runOps(o, x, cpu, blk.end_pc, blk.pc, blk.ninsn, cap);
        if (kwemu.stats_on and jc.enabled) {
            if (blk.jx.st == jc.never) cpu.priv.stats.jit.hb[jc.Cx.base + jc.Cx.never_passes] += 1;
            const n = cpu.priv.stats.jit.hb_gen[Ax.countdown] - prior;
            if (n != 0) remainingHeat(&cpu.priv.stats.op_hist, @as(u64, blk.jx.st) + blk.ninsn, n);
        }''')
    marker = '/// -Dkwemu-stats: a pass of b'
    edit(tier, marker, '''// Before each interpreted op: [1], [2..3], [4..7], ..., [2^19..].
fn remainingHeat(hist: *[192]u64, initial: u64, count: u64) void {
    var heat = initial;
    var left = count;
    while (left != 0) {
        const bucket = @min(19, std.math.log2_int(u64, heat | 1));
        const n = @min(left, heat -| (@as(u64, 1) << bucket) + 1);
        hist[100 + @as(usize, bucket)] += n;
        heat -|= n;
        left -= n;
    }
}

test "a64 tier v27stats remaining heat crosses buckets and stops at the actual side exit" {
    var hist: [192]u64 = @splat(0);
    remainingHeat(&hist, 9, 7);
    try std.testing.expectEqualSlices(u64, &.{ 0, 1, 4, 2 }, hist[100..104]);
    remainingHeat(&hist, 1 << 22, 400);
    try std.testing.expectEqual(@as(u64, 400), hist[119]);
}

test "a64 tier v27stats counts dynamic folded BL to RET, but not BR X30 or 25 instructions" {
    if (!kwemu.stats_on) return error.SkipZigTest;
    const mach = @import("machine.zig");
    const t = std.testing;
    for ([_]usize{ 2, 24, 25, 2 }, [_]bool{ true, true, true, false }) |length, ret| {
        var m = try mach.Machine.init(t.allocator);
        defer m.deinit();
        var words: [27]u32 = @splat(0xd503_201f);
        words[0] = 0x9400_0002; // BL .+8
        words[1] = mach.svc0;
        words[1 + length] = if (ret) 0xd65f_03c0 else 0xd61f_03c0;
        m.code(0x10000, &words);
        try t.expectEqual(mach.EV_SYSCALL, m.run(100));
        const hb = &m.cpu.priv.stats.jit.hb;
        try t.expectEqual(1, hb[jc.Cx.base + jc.Cx.bl]);
        try t.expectEqual(1, hb[jc.Cx.base + jc.Cx.indirect]);
        try t.expectEqual(@as(u64, @intFromBool(ret)), hb[jc.Cx.base + jc.Cx.returns]);
        try t.expectEqual(@as(u64, @intFromBool(ret and length <= 24)), hb[jc.Cx.base + jc.Cx.small_leaf]);
    }
}

''' + marker)
    edit(tier, '    g[Ax.core + 0] = j.compiles;', '''    cpu.priv.stats.jit.hb[jc.Cx.base + jc.Cx.version] = 2701;
    g[Ax.core + 0] = j.compiles;''')
    # Both tiers use the same test. Bias by one page so a cleared target
    # cannot count a return even at a very low guest PC.
    edit(op, 'const H = ops.H;', '''const H = ops.H;
const tierCx = @import("../emu/jitcore.zig").Cx;''')
    edit(op, '''    const imm = o[0].imm;
    switch (h) {''', '''    const imm = o[0].imm;
    if (kwemu.stats_on) {
        const hb = &cpu.priv.stats.jit.hb;
        switch (h) {
            .bl, .bl_f => {
                hb[tierCx.base + tierCx.bl] += 1;
                cpu.priv.v27_target = imm +% 4096;
            },
            .br, .blr => {
                hb[tierCx.base + tierCx.indirect] += 1;
                if (h == .br and o[0].a != 0) {
                    hb[tierCx.base + tierCx.returns] += 1;
                    if ((end_pc +% 4092) -% cpu.priv.v27_target < 24 * 4)
                        hb[tierCx.base + tierCx.small_leaf] += 1;
                }
                cpu.priv.v27_target = 0;
            },
            .b, .b_f, .bcond, .cbz, .tbz, .bcond_x, .cbz_x, .tbz_x => cpu.priv.v27_target = 0,
            else => {},
        }
    }
    switch (h) {''')
    # Emit *executions*, not compile-time or region membership counts.
    marker = '            pub fn statCx(e: *Emit, i: usize) void {'
    edit(jit, marker, '''            pub fn statBranch(e: *Emit, o: Op, pc: u64) void {
                if (!kwemu.stats_on) return;
                const target = priv_off + @offsetOf(@FieldType(Cpu, "priv"), "v27_target");
                var next: u64 = 0;
                switch (o.h) {
                    .bl, .bl_f => {
                        e.statCx(Cx.bl);
                        next = o.imm +% 4096;
                    },
                    .br, .blr => {
                        e.statCx(Cx.indirect);
                        if (o.h == .br and o.a != 0) {
                            e.statCx(Cx.returns);
                            e.k64(pc +% 4096);
                            e.get(l_cpu);
                            e.addr();
                            e.mem(W.i64_load, 3, target);
                            e.op(W.i64_sub);
                            e.k64(24 * 4);
                            e.op(W.i64_lt_u);
                            e.open(W.@"if", W.void_t);
                            e.statCx(Cx.small_leaf);
                            e.close();
                        }
                    },
                    .b, .b_f, .bcond, .cbz, .tbz, .bcond_x, .cbz_x, .tbz_x => {},
                    else => return,
                }
                e.get(l_cpu);
                e.addr();
                e.k64(next);
                e.mem(W.i64_store, 3, target);
            }

''' + marker)
    edit('src/a64/jit/branch.zig', 'pub fn emit(e: *Emit, o: Op, at: At) void {',
         '''pub fn emit(e: *Emit, o: Op, at: At) void {
    if (kwemu.stats_on) e.statBranch(o, at.pc);''')
    edit('src/a64/jit/emit.zig', '    branch.taken(e, o[k]);', '''    if (kwemu.stats_on) e.statBranch(o[k], pc_k);
    branch.taken(e, o[k]);''')
    edit(jit, '                const c_ops = I.ops(cpu, cb);', '''                const c_ops = I.ops(cpu, cb);
                if (kwemu.stats_on) e.statBranch(all[u - 1], pc);''')
    marker = '                // RET X30 returns straight to b.end_pc'
    edit(jit, marker, '''                if (kwemu.stats_on) e.statBranch(c_ops[c_ops.len - 1], cpc);
''' + marker)

    # Refuse stale pre-patch emitters even if both have stats enabled.
    stamp, = re.findall(r'const src_stamp: u32 = (0x[0-9a-f]+);', (tree / emitter).read_text())
    digest = hashlib.sha256(stamp.encode() + Path(__file__).read_bytes()).hexdigest()[:8]
    edit(emitter, f'const src_stamp: u32 = {stamp};',
         f'const src_stamp: u32 = if (kwemu.stats_on) 0x{digest} else {stamp};')
    # Check every anchor before writing anything.
    for path, source in files.items():
        (tree / path).write_text(source)
    print(f'Applied kw-v27-stats (diagnostic emitter 0x{digest}) to {tree}')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit('usage: python3 kw-v27-stats.py <patched v26 scratch tree>')
    apply(Path(sys.argv[1]).resolve())
