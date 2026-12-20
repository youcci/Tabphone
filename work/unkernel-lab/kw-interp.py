# SPDX-License-Identifier: GPL-2.0-or-later
"""Interpreter block chaining inside opexec.runOps + Apple ARM64 superops (ADRP+LDR64, TST+B.cond, LDR64+CBZ).
Usage: python3 kw-interp.py <target> [base_script.py]
"""
from pathlib import Path
import subprocess
import sys

target = Path(sys.argv[1]).resolve()
base_script = sys.argv[2] if len(sys.argv) > 2 else 'kw-fold.py'
subprocess.run([sys.executable, base_script, str(target)], check=True)

def edit(path, replacements):
    p = target / path
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {path}: {before!r}')
        s = s.replace(before, after)
    p.write_text(s)

edit('src/emu/kwemu.zig', [
    ('const tlb_n = 1 << tlb_bits;', 'pub const tlb_n = 1 << tlb_bits;'),
])

edit('src/a64/tier.zig', [
    # 1. Tag additional Apple ARM64 superops in decode (unused bits in g; JIT ignores them)
    ('''                } else if (prev.h == .movi and d.op().d == 0 and
                    d.op().a == prev.a and d.op().b == prev.a)
                {
                    prev.g |= 128;
                }
            }''',
     '''                } else if (prev.h == .movi and d.op().d == 0 and
                    d.op().a == prev.a and d.op().b == prev.a)
                {
                    prev.g |= 128;
                }
            }
            if (n != 0) {
                const prev = &o[n - 1];
                if (d.h() == .ldr64_i and prev.h == .movi and prev.g == 0 and d.op().b == prev.a) {
                    prev.g |= 64;
                } else if (d.h() == .bcond_x and prev.h == .ands_i and prev.f == 0 and prev.g == 0) {
                    prev.g |= 128;
                } else if (d.h() == .cbz_x and prev.h == .ldr64_i and prev.g == 0 and d.op().a == prev.a) {
                    prev.g |= 128;
                }
            }'''),
    # 2. Expose Ax, axReason, countdownHist for opexec.runOps chaining stats
    ('fn countdownHist(cpu: *Cpu, b: *const Block, passes: u64) void {',
     'pub fn countdownHist(cpu: *Cpu, b: *const Block, passes: u64) void {'),
    ('inline fn axReason(cpu: *Cpu, r: usize) void {',
     'pub inline fn axReason(cpu: *Cpu, r: usize) void {'),
    # 3. Call chained runOps from tier.run
    ('''        // Budget runOps may spend on further self-loop passes.
        var cap = left;
        if (kwemu.stats_on) axReason(cpu, Ax.never);
        if (jc.enabled) {
            const go = jit.C.ready(cpu, blk);
            if (go == .again) {
                // It compiled, and a flush came during the compile: blk may
                // be gone. Nothing of it ran; take it back and look it up
                // again (jitcore.zig, windowClose).
                left += blk.ninsn;
                continue;
            }
            if (go == .compiled) {
                const jl = @min(left, jc.max_jl);
                const ret = jc.enter(cpu, blk, x, jl);
                // The module that returned (with chaining, maybe not blk's).
                xs = jc.lastSlot(cpu);
                left = left - jl + (ret >> 8);
                // A region charges every further member in full before it
                // runs (like blk above); `code` refers to the last one.
                blk = jc.lastBlock(cpu);
                first = arena + cpu.opIndex(blk.op);
                const code: u32 = @intCast(ret & 0xff);
                if (kwemu.stats_on) {
                    xk = jitStats(cpu, b, blk, jl -% (ret >> 8), code);
                    xb = blk;
                }
                if (code >= jc.code_done) {
                    if (code >= jc.code_syscall) {
                        if (code < jc.code_side) {
                            // SVC, the block's last instruction, retired
                            // in compiled code (charged with the block; pc
                            // past it): what trapEvent does for it.
                            h.trap = .syscall;
                            cpu.priv.smc = 0;
                            return event(cpu, .syscall, 0, 0, 0);
                        }
                        left += blk.ninsn - (code - jc.code_side + 1);
                    }
                    left_region = true;
                    if (irq) |p| if (p.* != 0) return stopEvent(cpu, .interrupt, .compiled, blk.pc);
                    _ = epochCheck(cpu);
                    continue;
                }
                // Handed back before op `code`: the ops finish the pass.
                jc.handedBack(cpu);
                o = first + code;
                cap = 0;
                if (kwemu.stats_on) {
                    const dyn = jit.supported(first[code]);
                    axReason(cpu, if (dyn) Ax.tail_dyn else Ax.tail_static);
                    ax(cpu, if (dyn) Ax.hb_dyn else Ax.hb_static, 1);
                    if (first[code].h == .generic) ax(cpu, Ax.hb_class + genClass(first[code].aux()), 1);
                }
            } else if (blk.jx.st != jc.never) {
                cap = @min(left, blk.jx.st);
                if (kwemu.stats_on) axReason(cpu, Ax.countdown);
            }
        }
        x[ops.zr] = 0; // XZR while the ops run (compiled code left pc there)
        // Self-loop passes that fit `cap` run inside runOps.
        const r = opexec.runOps(o, x, cpu, blk.end_pc, blk.pc, blk.ninsn, cap);
        const passes = cap - r.left;
        left -= passes;
        if (jc.enabled and passes != 0) jc.loopDone(blk, passes);
        if (kwemu.stats_on and jc.enabled) countdownHist(cpu, blk, passes);
        if (r.next == .done or r.next == .side) {
            if (r.next == .side) {
                // Side exit after k + 1 instructions: refund the rest.
                const k = (@intFromPtr(r.op) - @intFromPtr(first)) / @sizeOf(Op);
                left += blk.ninsn - (k + 1);
            }
            if (irq) |p| if (p.* != 0) return stopEvent(cpu, .interrupt, .decoded, blk.pc);
            _ = epochCheck(cpu);
            continue;
        }
        // Left the block early: k instructions before r.op retired.
        const k: usize = (@intFromPtr(r.op) - @intFromPtr(first)) / @sizeOf(Op);
        left += blk.ninsn - k;''',
     '''        var can_chain = true;
        if (kwemu.stats_on) axReason(cpu, Ax.never);
        if (jc.enabled) {
            const go = jit.C.ready(cpu, blk);
            if (go == .again) {
                left += blk.ninsn;
                continue;
            }
            if (go == .compiled) {
                const jl = @min(left, jc.max_jl);
                const ret = jc.enter(cpu, blk, x, jl);
                xs = jc.lastSlot(cpu);
                left = left - jl + (ret >> 8);
                blk = jc.lastBlock(cpu);
                first = arena + cpu.opIndex(blk.op);
                const code: u32 = @intCast(ret & 0xff);
                if (kwemu.stats_on) {
                    xk = jitStats(cpu, b, blk, jl -% (ret >> 8), code);
                    xb = blk;
                }
                if (code >= jc.code_done) {
                    if (code >= jc.code_syscall) {
                        if (code < jc.code_side) {
                            h.trap = .syscall;
                            cpu.priv.smc = 0;
                            return event(cpu, .syscall, 0, 0, 0);
                        }
                        left += blk.ninsn - (code - jc.code_side + 1);
                    }
                    left_region = true;
                    if (irq) |p| if (p.* != 0) return stopEvent(cpu, .interrupt, .compiled, blk.pc);
                    _ = epochCheck(cpu);
                    continue;
                }
                jc.handedBack(cpu);
                o = first + code;
                can_chain = false;
                if (kwemu.stats_on) {
                    const dyn = jit.supported(first[code]);
                    axReason(cpu, if (dyn) Ax.tail_dyn else Ax.tail_static);
                    ax(cpu, if (dyn) Ax.hb_dyn else Ax.hb_static, 1);
                    if (first[code].h == .generic) ax(cpu, Ax.hb_class + genClass(first[code].aux()), 1);
                }
            } else if (blk.jx.st != jc.never) {
                if (kwemu.stats_on) axReason(cpu, Ax.countdown);
            }
        }
        if (kwemu.stats_on and jc.enabled and can_chain) countdownHist(cpu, blk, 0);
        x[ops.zr] = 0; // XZR while the ops run (compiled code left pc there)
        // Self-loop and interpreted block-to-block chaining run inside runOps.
        const r = opexec.runOps(o, x, cpu, blk, arena, if (can_chain) left else 0, can_chain);
        if (can_chain) left = r.left;
        blk = r.blk;
        first = arena + cpu.opIndex(blk.op);
        if (r.next == .done or r.next == .side) {
            if (r.next == .side) {
                // Only unchained hand-backs return .side (chained exits already refunded).
                const k = (@intFromPtr(r.op) - @intFromPtr(first)) / @sizeOf(Op);
                left += blk.ninsn - (k + 1);
            }
            if (irq) |p| if (p.* != 0) return stopEvent(cpu, .interrupt, .decoded, blk.pc);
            _ = epochCheck(cpu);
            continue;
        }
        // Left the block early: k instructions before r.op retired.
        const k: usize = (@intFromPtr(r.op) - @intFromPtr(first)) / @sizeOf(Op);
        left += blk.ninsn - k;'''),
])

edit('src/a64/opexec.zig', [
    ('const kwemu = @import("../emu/kwemu.zig");',
     'const kwemu = @import("../emu/kwemu.zig");\nconst jc = @import("../emu/jitcore.zig");\nconst Block = kwemu.Block;'),
    ('pub const Exit = struct { next: Next, op: [*]const Op, left: u64 };',
     'pub const Exit = struct { next: Next, op: [*]const Op, left: u64, blk: *Block };'),
    # Additional superops inside runOps switch (before doOp)
    ('''                if (h == .adds_rr or h == .adds_i or h == .movi) {
                    if (w >> 63 != 0) {
                        if (kwemu.stats_on) {
                            const next = if (h == .movi) H.add_i else H.bcond_x;
                            cpu.priv.stats.op_hist[@intFromEnum(next)] += 1;
                            const g = &cpu.priv.stats.jit.hb_gen;
                            g[@intCast(g[tier.Ax.cur])] += 1;
                        }
                        if (h == .movi) {
                            // X-width MOV/ADR(P) and in-place ADD/SUB.
                            slot(x, w, 1).* = o[0].imm +% o[1].imm;
                            o += 1;
                            break :blk .cont;
                        }
                        // CMP and a side exit. Keep W operands in the high
                        // half to compute all four flags at either width.
                        const cw: u6 = if (h == .adds_rr) @intCast((fld(w, 7) & 8) << 2) else sh(w, 4);
                        const lhs = slot(x, w, 2).* << cw;
                        const rhs = if (h == .adds_rr) slot(x, w, 3).* << cw else ~o[0].imm;
                        const diff = lhs -% rhs;
                        const zero: u64 = @intFromBool(diff == 0);
                        const carry: u64 = @intFromBool(lhs >= rhs);
                        const ov = ((lhs ^ rhs) & (lhs ^ diff)) >> 63;
                        const flags = ((diff >> 63) << 3) | (zero << 2) | (carry << 1) | ov;
                        nzcvPtr(x).* = @intCast(flags << 28);
                        o += 1; // refund relative to the branch, not CMP
                        if (((word(o) >> 32) >> @intCast(flags)) & 1 == 0) break :blk .cont;
                        x[ops.zr] = o[0].imm;
                        break :blk .side;
                    }
                }''',
     '''                if (h == .adds_rr or h == .adds_i or h == .movi or h == .ands_i or h == .ldr64_i) {
                    if (h == .movi and w >> 62 != 0) {
                        if (w >> 63 != 0) {
                            if (kwemu.stats_on) {
                                cpu.priv.stats.op_hist[@intFromEnum(H.add_i)] += 1;
                                const g = &cpu.priv.stats.jit.hb_gen;
                                g[@intCast(g[tier.Ax.cur])] += 1;
                            }
                            slot(x, w, 1).* = o[0].imm +% o[1].imm;
                            o += 1;
                            break :blk .cont;
                        }
                        // ADRP + LDR64_I: write ADRP result before load so a fault on LDR is exact.
                        const va = o[0].imm +% o[1].imm;
                        slot(x, w, 1).* = o[0].imm;
                        o += 1;
                        if (kwemu.stats_on) {
                            cpu.priv.stats.op_hist[@intFromEnum(H.ldr64_i)] += 1;
                            const g = &cpu.priv.stats.jit.hb_gen;
                            g[@intCast(g[tier.Ax.cur])] += 1;
                        }
                        const nw = word(o);
                        const v = ld(u64, cpu, va) orelse break :blk .fault;
                        slot(x, nw, 1).* = v;
                        break :blk .cont;
                    } else if (w >> 63 != 0) {
                        if (h == .ldr64_i) {
                            const v = ld(u64, cpu, slot(x, w, 2).* +% o[0].imm) orelse break :blk .fault;
                            slot(x, w, 1).* = v;
                            o += 1;
                            if (kwemu.stats_on) {
                                cpu.priv.stats.op_hist[@intFromEnum(H.cbz_x)] += 1;
                                const g = &cpu.priv.stats.jit.hb_gen;
                                g[@intCast(g[tier.Ax.cur])] += 1;
                            }
                            const nw = word(o);
                            const taken = ((v & (ones >> sh(nw, 5))) == 0) != (fld(nw, 4) != 0);
                            if (!taken) break :blk .cont;
                            x[ops.zr] = o[0].imm;
                            break :blk .side;
                        }
                        if (kwemu.stats_on) {
                            cpu.priv.stats.op_hist[@intFromEnum(H.bcond_x)] += 1;
                            const g = &cpu.priv.stats.jit.hb_gen;
                            g[@intCast(g[tier.Ax.cur])] += 1;
                        }
                        const flags: u64 = if (h == .ands_i) flg: {
                            const rr = (slot(x, w, 2).* & o[0].imm) << sh(w, 4);
                            break :flg ((rr >> 63) << 3) | (@as(u64, @intFromBool(rr == 0)) << 2);
                        } else flg: {
                            const cw: u6 = if (h == .adds_rr) @intCast((fld(w, 7) & 8) << 2) else sh(w, 4);
                            const lhs = slot(x, w, 2).* << cw;
                            const rhs = if (h == .adds_rr) slot(x, w, 3).* << cw else ~o[0].imm;
                            const diff = lhs -% rhs;
                            const zero: u64 = @intFromBool(diff == 0);
                            const carry: u64 = @intFromBool(lhs >= rhs);
                            const ov = ((lhs ^ rhs) & (lhs ^ diff)) >> 63;
                            break :flg ((diff >> 63) << 3) | (zero << 2) | (carry << 1) | ov;
                        };
                        nzcvPtr(x).* = @intCast(flags << 28);
                        o += 1;
                        if (((word(o) >> 32) >> @intCast(flags)) & 1 == 0) break :blk .cont;
                        x[ops.zr] = o[0].imm;
                        break :blk .side;
                    }
                }'''),
    # Chained runOps loop
    ('''pub fn runOps(o0: [*]const Op, x: [*]u64, cpu: *Cpu, end_pc: u64, pc0: u64, n: u64, left0: u64) Exit {
    @setEvalBranchQuota(10000);
    var left = left0;
    var o = o0;
    var w = word(o);
    // One central dispatch (a plain loop around the switch); see kwemu.md.
    // What follows an op that does not continue is outside the switch, so
    // `inline else` does not copy it into every kind that can leave
    // (a64/performance.md, Rejected designs: the smaller function runs cold
    // code 4-8% faster).
    while (true) {
        const r: Next = switch (@as(H, @enumFromInt(@as(u8, @truncate(w))))) {
            inline else => |h| blk: {
                if (kwemu.stats_on) {
                    cpu.priv.stats.op_hist[@intFromEnum(h)] += 1;
                    const g = &cpu.priv.stats.jit.hb_gen;
                    if (h != .goto) g[@intCast(g[tier.Ax.cur])] += 1;
                }
                if (h == .adds_rr or h == .adds_i or h == .movi or h == .ands_i or h == .ldr64_i) {''',
     '''pub fn runOps(o0: [*]const Op, x: [*]u64, cpu: *Cpu, blk0: *Block, arena: [*]const Op, left0: u64, can_chain: bool) Exit {
    @setEvalBranchQuota(10000);
    var left = left0;
    var blk = blk0;
    var first: [*]const Op = arena + cpu.opIndex(blk.op);
    var end_pc = blk.end_pc;
    var pc0 = blk.pc;
    var n: u64 = blk.ninsn;
    var cur_tgen = blk.tgen;
    var o = o0;
    var w = word(o);
    while (true) {
        const r: Next = switch (@as(H, @enumFromInt(@as(u8, @truncate(w))))) {
            inline else => |h| blk_op: {
                if (kwemu.stats_on) {
                    cpu.priv.stats.op_hist[@intFromEnum(h)] += 1;
                    const g = &cpu.priv.stats.jit.hb_gen;
                    if (h != .goto) g[@intCast(g[tier.Ax.cur])] += 1;
                }
                if (h == .adds_rr or h == .adds_i or h == .movi or h == .ands_i or h == .ldr64_i) {'''),
])

# Fix the remaining break :blk references and exit-chaining tail in opexec.zig
op_path = target / 'src/a64/opexec.zig'
s = op_path.read_text()
# Note: only the single-line replacement above replaced the first occurrence; replace all inside switch!
# Actually let's check cleanly and patch the tail of runOps!
old_tail = '''        if (r != .cont) {
            if (r == .done and x[ops.zr] == pc0 and left >= n and tier.quiet(cpu)) {
                left -= n;
                x[ops.zr] = 0;
                o = o0;
                w = word(o);
                continue;
            }
            return .{ .next = r, .op = o, .left = left };
        }'''
new_tail = '''        if (r != .cont) {
            if ((r == .done or r == .side) and can_chain) {
                if (r == .side) {
                    const k = (@intFromPtr(o) - @intFromPtr(first)) / @sizeOf(Op);
                    left += n - (k + 1);
                }
                if (tier.quiet(cpu)) {
                    const npc = x[ops.zr];
                    if (npc == pc0) {
                        if (left >= n and (!jc.enabled or blk.jx.st == jc.never or (blk.jx.st < jc.compiled and blk.jx.st > n))) {
                            if (jc.enabled and blk.jx.st != jc.never) blk.jx.st -= @intCast(n);
                            if (kwemu.stats_on and jc.enabled) tier.countdownHist(cpu, blk, 0);
                            left -= n;
                            x[ops.zr] = 0;
                            o = first;
                            w = word(o);
                            continue;
                        }
                    } else {
                        const nb_opt: ?*Block = blk_find: {
                            const set = kwemu.blockSet(npc);
                            const b0 = &cpu.priv.blocks[set];
                            const b1 = &cpu.priv.blocks[set + 1];
                            if ((npc ^ pc0) >> 12 == 0) {
                                if (b0.pc == npc and b0.tgen == cur_tgen) break :blk_find b0;
                                if (b1.pc == npc and b1.tgen == cur_tgen) break :blk_find b1;
                            } else {
                                const vpn = npc >> 12;
                                const xt = cpu.priv.tlb_x[2 * @as(usize, @intCast(vpn & (kwemu.tlb_n - 1))) ..][0..2];
                                const g = if (xt[0].tag == vpn) xt[0].gen else if (xt[1].tag == vpn) xt[1].gen else 0;
                                if (g != 0) {
                                    if (b0.pc == npc and b0.tgen == g) break :blk_find b0;
                                    if (b1.pc == npc and b1.tgen == g) break :blk_find b1;
                                }
                            }
                            break :blk_find null;
                        };
                        if (nb_opt) |nb| {
                            const ni: u64 = nb.ninsn;
                            if (ni <= left and (!jc.enabled or nb.jx.st == jc.never or (nb.jx.st < jc.compiled and nb.jx.st > ni))) {
                                if (jc.enabled and nb.jx.st != jc.never) nb.jx.st -= @intCast(ni);
                                if (kwemu.stats_on) {
                                    kwemu.count(cpu, "blocks", 1);
                                    kwemu.count(cpu, "block_insns", ni);
                                    if (jc.enabled) tier.countdownHist(cpu, nb, 0);
                                    tier.axReason(cpu, if (jc.enabled and nb.jx.st != jc.never) tier.Ax.countdown else tier.Ax.never);
                                }
                                left -= ni;
                                blk = nb;
                                first = arena + cpu.opIndex(nb.op);
                                o = first;
                                end_pc = nb.end_pc;
                                pc0 = nb.pc;
                                n = ni;
                                cur_tgen = nb.tgen;
                                x[ops.zr] = 0;
                                w = word(o);
                                continue;
                            }
                        }
                    }
                }
                return .{ .next = .done, .op = o, .left = left, .blk = blk };
            }
            return .{ .next = r, .op = o, .left = left, .blk = blk };
        }'''
if s.count(old_tail) != 1:
    raise ValueError('Check runOps tail in opexec.zig')
s = s.replace(old_tail, new_tail)
# Replace all `break :blk ` inside runOps only (after `pub fn runOps`)
idx = s.index('pub fn runOps(')
s = s[:idx] + s[idx:].replace('break :blk ', 'break :blk_op ')
op_path.write_text(s)

with (target / 'src/a64/tier_tests.zig').open('a') as f:
    f.write('\n' + Path('kw-interp-test.zig').read_text())
