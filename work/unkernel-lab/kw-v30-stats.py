# SPDX-License-Identifier: GPL-2.0-only
"""Run after the full v29/v30 optimization chain, before building both Wasms.

    python3 kw-v30-stats.py /v29stats

Accepts either the ordinary or kw-v27-stats.py patched emitter. The release
emitter stamp and layout stay unchanged. With -Dkwemu-stats=true the first
ten counters occupy hb[182:192], the rest op_hist[136:148], followed by
version 3001. These are holes in the 1269-word SDK layout. See v30Stats.
"""
import hashlib
from pathlib import Path
import re
import subprocess
import sys


def apply(tree):
    here = Path(__file__).resolve().parent
    core = 'src/emu/kwemu.zig'
    jit = 'src/emu/jitcore.zig'
    tier = 'src/a64/tier.zig'
    dispatch = 'src/emu/kwv29_dispatch.zig'
    objc = 'src/a64/jit/objc.zig'
    vec = 'src/a64/jit/vec.zig'
    emitter = 'src/jit-emitter.zig'
    if not (tree / dispatch).is_file():
        raise ValueError('Apply the v29 memory, dispatch and ObjC/FP patches first')
    if not (tree / emitter).is_file():
        subprocess.run([sys.executable, here / 'kw-v26-emitter.py', tree], check=True)
    if 'v27_target:' not in (tree / core).read_text():
        subprocess.run([sys.executable, here / 'kw-v27-stats.py', tree], check=True)
    files = {}

    def edit(path, old, new):
        if path not in files:
            files[path] = (tree / path).read_text()
        if files[path].count(old) != 1:
            raise ValueError(f'Expected one post-v29 anchor in {path}: {old[:90]!r}')
        files[path] = files[path].replace(old, new)

    def after(path, marker, code):
        edit(path, marker, marker + code)

    # Linux links both kw_debug_* symbols with --export-if-defined. Keep
    # the harness entry private to kwemu and let the lab use the same
    # function through the existing table. Three u64s immediately before
    # the emitter buffer identify the layout, owning CPU and reader.
    run = 'src/a64/run.zig'
    harness = 'src/emu/harness.zig'
    edit(run, '''    if (kwemu.stats_on) @export(&kw_debug_stats, .{ .name = "kw_debug_stats" });
    if (kwemu.stats_on and @import("../emu/jitcore.zig").enabled)
        @export(&kwemu.kw_debug_cpu_of_jit_buf, .{ .name = "kw_debug_cpu_of_jit_buf" });''',
         '''    if (kwemu.stats_on) @export(&kw_debug_stats, .{ .name = "kw_v30_counters" });''')
    edit(harness, 'extern fn kw_debug_stats(', 'extern fn kw_v30_counters(')
    edit(harness, '        kw_debug_stats(m.cpu, &st);', '        kw_v30_counters(m.cpu, &st);')
    edit(jit, '    buf: [buf_size]u8,', '''    stats_header: if (kwemu.stats_on) [3]u64 else extern struct {},
    buf: [buf_size]u8,''')
    after(run, '    kwemu.cpuInit(cpu);', '''
    if (kwemu.stats_on and @import("../emu/jitcore.zig").enabled) {
        const State = @import("../emu/jitcore.zig").State;
        comptime std.debug.assert(@offsetOf(State, "buf") == @offsetOf(State, "stats_header") + 24);
        cpu.priv.jit.stats_header = .{ 0x4b575330_00000bb9, @intFromPtr(cpu), @intFromPtr(&kw_debug_stats) };
    }''')

    # All generated increments use the same offsets as Zig. Cpu.init zeros
    # the whole allocation. The diagnostic PC tags never enter kw_counters.
    after(jit, 'pub const State = if (enabled) extern struct {', '''
    recompile: if (kwemu.stats_on) [4096]u64 else extern struct {},''')
    marker = 'pub const Cx = struct {'
    edit(jit, marker, '''pub const V30 = enum(u32) {
    xfer_way0, xfer_way1, xfer_back, xfer_miss,
    objc_send_hit, objc_send_wrap_bail, objc_send_bail, objc_rc_hit, objc_rc_bail, fp_inf_fast,
    tlb_read_hb, tlb_write_hb, tlb_read_refills, tlb_span_narrowed,
    recomp_straddle, recomp_grow, recomp_stale, recomp_evict,
    prog_saved, prog_restored, prog_invalidated, prog_throttled, version,

    fn offset(i: V30) u64 {
        const n: u64 = @intFromEnum(i);
        return if (n < 10) @offsetOf(kwemu.Stats, "jit") + @offsetOf(kwemu.JitStats, "hb") + 8 * (182 + n)
            else @offsetOf(kwemu.Stats, "op_hist") + 8 * (136 + n - 10);
    }

    pub fn word(i: V30, cpu: *Cpu) *u64 {
        const words: [*]u64 = @ptrCast(&cpu.priv.stats);
        return &words[i.offset() / 8];
    }
};

pub fn v30(cpu: *Cpu, i: V30) void {
    if (kwemu.stats_on) i.word(cpu).* += 1;
}

// Mark lost *compiled* PCs, not cold decodes. Consume only on successful
// submission, once per module. Direct-map collisions lose attribution,
// never transfer a cause to another PC. A64 PCs are 4-byte aligned.
pub fn lostCode(cpu: *Cpu, pc: u64, why: V30) void {
    if (!kwemu.stats_on) return;
    const tag: u64 = switch (why) {
        .recomp_straddle => 3, .recomp_stale => 2, .recomp_evict => 1, else => unreachable,
    };
    cpu.priv.jit.recompile[recompIndex(pc)] = pc | tag;
}

fn recompIndex(pc: u64) usize {
    return @intCast(((pc >> 2) ^ (pc >> 14) ^ (pc >> 26)) & 4095);
}

fn countRecompile(cpu: *Cpu, rg: *Region, grew: bool) void {
    var reason: u64 = 0;
    for (rg.idx[0..rg.n]) |idx| {
        const pc = cpu.priv.blocks[idx].pc;
        const entry = &cpu.priv.jit.recompile[recompIndex(pc)];
        if ((entry.* ^ pc) > 3) continue;
        reason = @max(reason, entry.* & 3);
        entry.* = 0;
    }
    if (grew) return v30(cpu, .recomp_grow);
    switch (reason) {
        3 => v30(cpu, .recomp_straddle),
        2 => v30(cpu, .recomp_stale),
        1 => v30(cpu, .recomp_evict),
        else => {},
    }
}

''' + marker)
    marker = '            pub fn statCx(e: *Emit, i: usize) void {'
    edit(jit, marker, '''            pub fn stat30(e: *Emit, i: V30) void {
                if (kwemu.stats_on) e.statAt(priv_off + @offsetOf(@FieldType(Cpu, "priv"), "stats") + i.offset());
            }

''' + marker)
    after(tier, '    cpu.priv.stats.jit.hb[jc.Cx.base + jc.Cx.v29_version] = 2901;', '''
    comptime {
        std.debug.assert(jc.Cx.base + jc.Cx.fp_hand < 182 and kwemu.max_ops == 192);
        std.debug.assert(136 + @intFromEnum(jc.V30.version) - 10 < Ar.base);
        std.debug.assert(kwemu.cpu_size == 24 << 20);
    }
    jc.V30.version.word(cpu).* = 3001;
    // Invalidation is global, sometimes called without a CPU. Snapshot
    // the same monotonic generation per vCPU and take MAX, never SUM.
    jc.V30.prog_invalidated.word(cpu).* = jc.progressGeneration() - 1;''')

    # Only failed fills reach handBack. Include split-vector reads in the
    # old total too. A successful two-page copy is one recovered load.
    after(jit, '                if (kwemu.stats_on) e.statCx(Cx.tlb_handbacks);', '''
                if (kwemu.stats_on) e.stat30(if (tlb_off == tlb_r_off) .tlb_read_hb else .tlb_write_hb);''')
    marker = '''                e.handBack(k, pc);
                e.close();
                if (save_add)'''
    edit(jit, marker, '''                if (kwemu.stats_on) {
                    e.statCx(Cx.tlb_handbacks);
                    e.stat30(.tlb_read_hb);
                }
''' + marker)
    marker = '        if (n0 >= size) return self.readHost(va) catch 0;'
    edit(core, marker, '''        if (stats_on and n0 >= size) {
            const addr = self.readHost(va) catch return 0;
            if (addr != 0) jc.v30(self, .tlb_read_refills);
            return addr;
        }
''' + marker)
    after(core, '        const buf = std.mem.asBytes(&self.priv.jit.split);', '''
        if (stats_on) jc.v30(self, .tlb_read_refills);''')
    after(jit, '    if (st.owner[i] == 0 or !v29.straddled(&st.spans[v29.markIndex(lastBlock(cpu).pc)], cpu.icount)) return;', '''
    if (kwemu.stats_on) {
        v30(cpu, .tlb_span_narrowed);
        lostCode(cpu, lastBlock(cpu).pc, .recomp_straddle);
    }''')
    after(core, '        if (stats_on and heat == jc.never) a64_tier.axLost(self, b, false);', '''
        if (stats_on and jc.enabled and b.jx.st >= jc.compiled)
            jc.lostCode(self, b.pc, if (b.pc == pc) .recomp_stale else .recomp_evict);''')
    after(jit, '            cpu.priv.jit.transfers.drop(b.pc);\n            b.jx.st = st.threshold; // recompiled when hot again', '''
            if (kwemu.stats_on and why == .clock) lostCode(cpu, b.pc, .recomp_evict);''')
    after(jit, '        dropMember(cpu, b, .ring);', '''
        if (kwemu.stats_on) lostCode(cpu, b.pc, .recomp_evict);''')
    after(jit, 'pub const Region = struct {', '''
    stats_grew: if (kwemu.stats_on) bool else void = if (kwemu.stats_on) false else {},''')
    after(jit, '                st.grows += 1;', '''
                if (kwemu.stats_on) rg.stats_grew = true;''')
    after(jit, '            st.compiles += 1;', '''
            if (kwemu.stats_on) countRecompile(cpu, rg, rg.stats_grew or grow != null or (policy.safe_grow and rg.shadow.exit));''')

    # The fallback chain cache has two miss exits, including a stale slot.
    # A hit that subsequently runs out of budget is still a lookup hit.
    after(jit, '                    e.hintIf(W.void_t, way == 0);', '''
                    if (kwemu.stats_on) e.stat30(if (way == 0) .xfer_way0 else .xfer_way1);''')
    marker = '''                e.op(W.br);
                e.uleb(2); // leave
                e.close(); // ic_hit:'''
    edit(jit, marker, '''                if (kwemu.stats_on) e.stat30(.xfer_miss);
''' + marker)
    marker = '''                e.hintBr(false);
                e.uleb(1); // leave
                e.get(I.l_va);
                e.addr();
                e.mem(W.i64_load, 3, @offsetOf(ChainEntry, "info"));'''
    edit(jit, marker, '''                if (kwemu.stats_on) {
                    e.hintIf(W.void_t, false);
                    e.stat30(.xfer_miss);
                    e.op(W.br);
                    e.uleb(2);
                    e.close();
                    e.stat30(.xfer_back);
                } else {
                    e.hintBr(false);
                    e.uleb(1); // leave
                }
                e.get(I.l_va);
                e.addr();
                e.mem(W.i64_load, 3, @offsetOf(ChainEntry, "info"));''')

    # Wrap is a subset of send bails. A key mismatch at the first
    # bucket requires wrapping only when that bucket is nonempty.
    after(objc, '    // start, not after an empty one, not without the budget.', '''
    if (kwemu.stats_on) {
        e.get(l_key);
        e.k64(0);
        e.op(W.i64_ne);
        e.get(cm.l_va);
        binary(e, l_cache, 0xffff_ffff_ffff, W.i64_and);
        e.op(W.i64_eq);
        e.op(W.i32_and);
        e.open(W.@"if", W.void_t);
        e.stat30(.objc_send_wrap_bail);
        e.close();
    }''')
    after(objc, '    if (fast == .send) send(e) else count(e, o[k + 1].b, fast == .release);', '''
    if (kwemu.stats_on) e.stat30(if (fast == .send) .objc_send_hit else .objc_rc_hit);''')
    marker = '    e.exit(o[k].imm, if (e.rg != null) jc.code_done_side else jc.code_side + k);'
    edit(objc, marker, '''    if (kwemu.stats_on) e.stat30(if (fast == .send) .objc_send_bail else .objc_rc_bail);
''' + marker)
    for marker in ('    // res = bitselect(a, bitselect(b, r, qnan_b), qnan_a)',
                   '        // special_val = ((t_ext & 0x8000) << 16) | 0x7f80_0000 | ((t_ext & 0x3ff) << 13)'):
        after(vec, marker, '\n' + marker.split('//')[0] + 'if (kwemu.stats_on) e.stat30(.fp_inf_fast);')

    # Count successful publications, not attempts rejected by the CAS.
    marker = '        pub fn save(q: *Self, host: u64, gen: u32, th: u32, left: u32) void {'
    after(dispatch, marker, '''
            _ = q.publish(host, gen, th, left);
        }

        pub fn publish(q: *Self, host: u64, gen: u32, th: u32, left: u32) bool {''')
    for marker in ('left >= th or th <= 64)', 'old & mask >= done)'):
        edit(dispatch, marker + ' return;', marker + ' return false;')
    edit(dispatch, 'tag | done, .monotonic, .monotonic) orelse return;',
         'tag | done, .monotonic, .monotonic) orelse return true;')
    after(jit, '    const left = st.threshold -| (countdown(cpu, b) -| s);', '''
    if (kwemu.stats_on) {
        const saved = if (st.heat_cluster < 4)
            shared_progress[st.heat_cluster].publish(b.host, gen, st.threshold, left)
        else
            st.local_progress.publish(b.host, gen, st.threshold, left);
        if (saved) v30(cpu, .prog_saved);
        return;
    }''')
    after(jit, '        b.flags |= restored;', '''
        if (kwemu.stats_on) v30(cpu, .prog_restored);''')
    after(jit, '    if (dispatch.take(&cpu.priv.jit.heat_tokens)) return true;', '''
    if (kwemu.stats_on) v30(cpu, .prog_throttled);''')

    # v27-leaf folds BR/RET to direct B, sometimes B_f. Retain the
    # diagnostic classification through both rewrites, in an unused byte.
    marker = '                    d = .{ .lo = @intFromEnum(ops.H.b), .imm = t, .ends = true };'
    after(tier, marker, '''
                    if (kwemu.stats_on) {
                        const tag: u64 = if (inst & (1 << 22) == 0) 1 else if (r == 30 and n - call <= 24) 3 else 2;
                        d.lo |= tag << 8;
                    }''')
    edit(tier, '} else d.lo = @intFromEnum(ops.H.b_f);',
         '} else d.lo = @intFromEnum(ops.H.b_f) | (if (kwemu.stats_on) d.lo & 0xff00 else 0);')
    after(jit, '            pub fn statBranch(e: *Emit, o: Op, pc: u64) void {\n                if (!kwemu.stats_on) return;', '''
                if ((o.h == .b or o.h == .b_f) and o.a != 0) {
                    e.statCx(Cx.indirect);
                    if (o.a >= 2) e.statCx(Cx.returns);
                    if (o.a == 3) e.statCx(Cx.small_leaf);
                }''')
    after('src/a64/opexec.zig', '''        const hb = &cpu.priv.stats.jit.hb;
        switch (h) {''', '''
            .b, .b_f => {
                if (o[0].a != 0) hb[tierCx.base + tierCx.indirect] += 1;
                if (o[0].a >= 2) hb[tierCx.base + tierCx.returns] += 1;
                if (o[0].a == 3) hb[tierCx.base + tierCx.small_leaf] += 1;
                cpu.priv.v27_target = 0;
            },''')
    edit('src/a64/opexec.zig', '            .b, .b_f, .bcond, .cbz, .tbz, .bcond_x, .cbz_x, .tbz_x => cpu.priv.v27_target = 0,',
         '            .bcond, .cbz, .tbz, .bcond_x, .cbz_x, .tbz_x => cpu.priv.v27_target = 0,')

    # The release byte budgets in the generated tree predate stats.
    # Measure and subtract only the emitted counter load/add/store bytes.
    after(jit, 'const builtin = @import("builtin");', '''
pub var counter_bytes: usize = 0;''')
    after(jit, '            fn statAt(e: *Emit, off: u64) void {', '''
                const start = e.pos;
                defer if (builtin.is_test) { counter_bytes += e.pos - start; };''')
    after(jit, '        pub fn emitModuleEx(cpu: *Cpu, b: *const Block, rg: ?*Region, limit: *usize, closed: bool) Error!usize {', '''
            if (builtin.is_test) counter_bytes = 0;''')
    v26 = 'src/a64/jit/kw-v26-opt-test.zig'
    after(v26, '            const standalone = try Jit.emitModule(m.cpu, a, null, &limit);', '''
            const standalone_counters = jc.counter_bytes;''')
    edit(v26, 'try t.expect(singleton <= standalone + 8);',
         'try t.expect(singleton - jc.counter_bytes <= standalone - standalone_counters + 8);')
    edit('src/a64/jit/kw-v27-codegen-test.zig', 'try t.expect(bytes.len < 4000)',
         'try t.expect(bytes.len - jc.counter_bytes < 4000)')

    # v29 caches FPCR and sends SCVTF through jitFp with FZ set. Exercise
    # both the fast and FZ cases, retaining the exact result/FPSR checks.
    tests = 'src/a64/jit/tests.zig'
    source = (tree / tests).read_text()
    case = source[source.index('test "a64 jit: exact widened'):source.index('test "a64 jit: adjacent vector adds')]
    check = '''        var calls: [2]u64 = .{ 0, 0 };
        for (words, 0..) |word, i| {
            const key = @as(u64, word & 0xffff_fc00) | (1 << 32);
            for (0..kwemu.gen_words_n) |entry| {
                if (generic[3 * entry] == key) calls[i] += generic[3 * entry + 1];
            }
        }
        try t.expectEqual([2]u64{ @intFromBool(fpcr != 0), 0 }, calls);
    }
    }
}

'''
    edit(tests, case, case[:case.index('        for (words)')].replace(
        '    var m =', '    for ([_]u32{ 0, c.FPCR_FZ }) |fpcr| {\n    var m =').replace(
        'm.regs.fpcr = c.FPCR_FZ;', 'm.regs.fpcr = fpcr;') + check)

    stamp, = re.findall(r'const src_stamp: u32 = if \(kwemu.stats_on\) (0x[0-9a-f]+) else ', (tree / emitter).read_text())
    digest = hashlib.sha256(stamp.encode() + Path(__file__).read_bytes()).hexdigest()[:8]
    edit(emitter, f'if (kwemu.stats_on) {stamp} else ', f'if (kwemu.stats_on) 0x{digest} else ')
    for path, source in files.items():
        (tree / path).write_text(source)
    print(f'Applied kw-v30-stats (diagnostic emitter 0x{digest}) to {tree}')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit('usage: python3 kw-v30-stats.py <patched v29/v30 scratch tree>')
    apply(Path(sys.argv[1]).resolve())
