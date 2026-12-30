# SPDX-License-Identifier: GPL-2.0-only
"""Patch the shipped v29 tree in place, before kw-v26-emitter.py.

Each KW_V30_* switch below is independent. Zeroing all six leaves even
the source stamp unchanged. All new function indices are loaded from the
running CPU, so the off-thread emitter never needs the kernel's table.
"""
import os
from pathlib import Path
import sys


def flag(name, default='1'):
    key = 'KW_V30_' + name
    value = os.environ.get(key, default)
    if value not in ('0', '1'):
        raise ValueError(f'{key} must be 0 or 1')
    return value == '1'


chain = flag('SHARED_CHAIN')
objc = flag('OBJC_COMPACT')
xfer = flag('XFER_HASH')
mem = flag('MEM_OPT')
delta = flag('BASE_DELTA_PC')
keep = flag('PROGRESS_KEEP', '0')
tree = Path(sys.argv[1]).resolve()
if not any((chain, objc, xfer, mem, delta, keep)):
    sys.exit(0)
if (tree / 'src/jit-emitter.zig').exists():
    raise ValueError('Run kw-v30-opt.py before kw-v26-emitter.py')

emu = tree / 'src/emu'
jit = tree / 'src/a64/jit'
jc = emu / 'jitcore.zig'
cpu = emu / 'kwemu.zig'
dispatch = emu / 'kwv29_dispatch.zig'
memory = emu / 'kwv29_mem.zig'
interp = jit.parent / 'objc.zig'
compiled = jit / 'objc.zig'
emit = jit / 'emit.zig'
files = {}


def read(path):
    if path not in files:
        files[path] = path.read_text()
    return files[path]


def edit(path, old, new, count=1):
    source = read(path)
    if source.count(old) != count:
        raise ValueError(f'{path}: expected {count}, got {source.count(old)} for {old!r}')
    files[path] = source.replace(old, new)


def before(path, anchor, code):
    edit(path, anchor, code + anchor)


def section(path, start, end, new):
    source = read(path)
    i = source.index(start)
    edit(path, source[i:source.index(end, i)], new)


def register(field, function):
    before(jc, '    fill_fn: u64,', f'    {field}: u64,\n')
    before(jc, '    if (v29.refill) st.fill_fn = @intFromPtr(&Cpu.jitReadFill);',
           f'    st.{field} = @intFromPtr(&{function});\n')


if chain or objc:
    before(jc, '            /// Call the kwemu function at table index', '''            /// Type 0. Read the actual engine's table index, even for worker-built modules.
            pub fn callCpu(e: *Emit, comptime field: []const u8, tail_call: bool) void {
                const off = jit_off + @offsetOf(State, field);
                e.get(l_cpu);
                e.addr();
                if (e.mem32) e.mem(W.i32_load, 2, off) else e.mem(W.i64_load, 3, off);
                e.op(if (tail_call) 0x13 else W.call_indirect);
                e.uleb(0);
                e.uleb(0);
            }
''')

if xfer:
    edit(dispatch, '((pc >> 2) ^ (pc >> 13)) & 1023',
         '((pc >> 2) ^ (pc >> 13) ^ (pc >> 27)) & 1023')
    if not chain:
        before(jc, '''                e.k64(1023);
                e.op(W.i64_and);
                e.k64(5);''', '''                e.get(I.l_npc);
                e.k64(27);
                e.op(W.i64_shr_u);
                e.op(W.i64_xor);
''')

if chain:
    # Without tail-call on the *engine* target a Zig call grows the Wasm
    # stack on every transfer, even if the module calls us with opcode 0x13.
    # Keep the standalone worker at its previous feature level. The
    # emitter patch inserts its target (wasm64) after this pass.
    build = tree / 'build.zig'
    config = read(build)
    start = config.index('    const wasm64 = b.resolveTargetQuery(')
    target = config[start:config.index('    const kw_h_wasm =', start)]
    engine = target.replace('const wasm64 =', 'const engine64 =').replace(
        '&.{ .bulk_memory,', '&.{ .tail_call, .bulk_memory,')
    files[build] = (config[:start] + target + engine +
                    config[start + len(target):].replace('kwemuModule(b, wasm64,', 'kwemuModule(b, engine64,')
                    .replace('.target = wasm64,', '.target = engine64,'))
    # wasm-opt needs the feature explicitly for stripped harnesses.
    edit(tree / 'test/a64-test.mjs', '"--enable-simd", "--memory64-lowering"',
         '"--enable-simd", "--enable-tail-call", "--memory64-lowering"')
    edit(tree / 'kernel/build.sh', '-g --enable-simd --memory64-lowering',
         '-g --enable-simd --enable-tail-call --memory64-lowering')
    register('chain_fn', 'jitChainOut')
    before(jc, '/// What every stub does.', '''/// Only enter() publishes records. The backing caches additionally need
/// their address-space epoch and target slot generation checked on every hit.
pub fn transferInfo(st: *State, pc: u64) ?u64 {
    const set = &st.transfers.xfer[dispatch.xferSet(pc)];
    if (set[0].pc == pc) return set[0].info;
    if (set[1].pc == pc) {
        const hit = set[1];
        set[1] = set[0];
        set[0] = hit;
        return hit.info;
    }
    var ce = &st.slot_ic[st.cur_slot & (slot_ic_n - 1)];
    if (ce.pc != pc or ce.epoch != st.chain_epoch) ce = &st.chain_cache[chainIndex(pc)];
    if (ce.pc != pc or ce.epoch != st.chain_epoch or ce.sgen != st.slot_gen[ce.slot]) return null;
    return ce.info;
}

/// x[32] is already committed. Keep the original result intact until
/// the successor is known, charged and safe to enter (including SMP SMC).
pub fn jitChainOut(x: u64, cpu: u64, irqp: u64, result: u64) callconv(.c) u64 {
    const p: *Cpu = @ptrFromInt(cpu);
    const st = &p.priv.jit;
    const regs: [*]const u64 = @ptrFromInt(x);
    const jl = result >> 8;
    const info = transferInfo(st, regs[32]) orelse return chainLeft(p, result);
    const sm: u32 = @intCast((info >> 31) & 0x1ffff);
    const next = cpu + (info & 0xffffff);
    const own = lastSlot(p);
    if (sm & 0xfff != own) {
        const mult = st.grow_mult[own]; // zero for a closed module
        if (mult != 0) {
            const b: *Block = @ptrFromInt(next);
            const hits = @as(u64, b.jx.hits) + 1;
            if (hits >= @as(u64, st.grow_threshold) * mult) return chainLeft(p, result);
            b.jx.hits = @truncate(hits);
        }
    }
    const charge = (info >> 24) & 127;
    if (jl < charge or @atomicLoad(u32, @as(*const u32, @ptrFromInt(irqp)), .monotonic) != 0)
        return chainLeft(p, result);
    if (@import("../a64/tier.zig").multi_cpu) {
        const a = &p.priv.a64;
        const epoch: *const volatile u64 = @ptrFromInt(a.epoch_ptr);
        if (epoch.* != a.seen_epoch) return chainLeft(p, result);
    }
    st.cur = next;
    st.cur_slot = sm;
    if (kwemu.stats_on) p.priv.stats.jit.hb[Cx.base + Cx.chained] += 1;
    const target: JitFn = @ptrFromInt(info >> 48);
    return @call(.always_tail, target, .{ x, cpu, irqp, jl - charge });
}

inline fn chainLeft(cpu: *Cpu, result: u64) u64 {
    if (kwemu.stats_on) cpu.priv.stats.jit.hb[Cx.base + Cx.chain_left] += 1;
    return result;
}

''')
    edit(jc, '                const lt = l_tg; // a region local of the core, free at the exit\n', '')
    section(jc, '                const cc_off = jit_off + @offsetOf(State, "chain_cache");',
            '                e.close(); // if done', '''                e.get(l_x);
                e.get(l_cpu);
                e.get(l_irq);
                e.get(l_jl);
                e.k64(8);
                e.op(W.i64_shl);
                e.get(I.l_code);
                e.op(W.i64_or);
                e.callCpu("chain_fn", true);
''')

if keep:
    before(jc, '    if (dispatch.take(&cpu.priv.jit.heat_tokens)) return true;', """    // The marker may already have reached a sibling's local countdown
    // when an IC IVAU retired its generation.
    if (decodeGeneration(b) != progressGeneration()) {
        b.flags &= ~restored;
        b.jx.st = cpu.priv.jit.threshold;
        return false;
    }
""")
    # Reserve the all-ones count. A stale decode can at most displace
    # another record, never qualify for a new generation.
    edit(dispatch, 'const done = @min(mask, th - @max(64, left));',
         'const done = @min(mask - 1, th - @max(64, left));')
    before(dispatch, '            // ready() compiles at <= ninsn.', '''            if (entry & mask == mask) return 1;
''')
    before(dispatch, '        pub fn clear(q: *Self, host: u64, gen: u32)', '''        pub fn installed(q: *Self, host: u64, gen: u32) void {
            if (host >= 1 << 34 or gen >= max_gen) return;
            @atomicStore(u64, q.cell(host), key(host, gen) | mask, .monotonic);
        }

''')
    edit(jc, '''    if (st.heat_cluster < 4)
        shared_progress[st.heat_cluster].clear(b.host, decodeGeneration(b))
    else
        st.local_progress.clear(b.host, decodeGeneration(b));''', '''    const gen = decodeGeneration(b);
    if (gen != progressGeneration()) return;
    if (st.heat_cluster < 4)
        shared_progress[st.heat_cluster].installed(b.host, gen)
    else
        st.local_progress.clear(b.host, gen);''')

if mem:
    register('write_fn', 'Cpu.jitWriteFill')
    # Share the walk, including PTE validation, TBI, reverse mapping and
    # flush logging. Reject unsafe mappings *before* publishing a TLB tag.
    before(cpu, '    /// v29: a compiled load', '''    /// A speculative store miss. Only the replaying interpreter may
    /// take a fault, split a store, change a dirty bit or invalidate code.
    pub fn jitWriteFill(x: u64, cpu: u64, va: u64, size: u64) callconv(.c) u64 {
        _ = x;
        if (size == 0 or size > page_size or (va & page_mask) + size > page_size) return 0;
        const self: *Cpu = @ptrFromInt(@as(usize, @intCast(cpu)));
        const page = self.walk(va, .write, true) catch return 0;
        return page + (va & page_mask);
    }

''')
    edit(cpu, '    noinline fn translate(self: *Cpu, addr: u64, access: core.Access) core.Error!u64 {',
         '''    inline fn translate(self: *Cpu, addr: u64, access: core.Access) core.Error!u64 {
        return self.walk(addr, access, false);
    }

    noinline fn walk(self: *Cpu, addr: u64, access: core.Access, comptime jit_write: bool) core.Error!u64 {''')
    before(cpu, '''        const vpn = addr >> page_shift;
        const i = xset(vpn);''', '''        if (jit_write) {
            // arch/wasm _PAGE_SPECIAL: PFN/device mapping. Reject executable
            // mappings too, even if no CPU has decoded the page yet.
            if (pte & (pte_x | (1 << 8)) != 0 or host == 0) return error.PageFault;
            if (@import("builtin").cpu.arch.isWasm() and host >> page_shift >= @wasmMemorySize(0) * 16)
                return error.PageFault;
            if (self.isMarked(host) or self.hasGlobalCodePage(host)) return error.PageFault;
        }
''')
    before(cpu, '                self.rmapLink(d, host);', '''                if (jit_write and self.priv.tlb_r[d].tag != vpn) {
                    // A mixed batch can satisfy its first load from the write
                    // check alone. The walk rejected write-only PTEs, so warm
                    // the read lane too for subsequent loads and ObjC probes.
                    self.priv.tlb_r[d] = .{ .tag = vpn, .add = add };
                    self.logFill(d);
                }
''')
    edit(jc, '                .fill_fn = jit_off + @offsetOf(State, "fill_fn"),',
         '''                .fill_fn = jit_off + @offsetOf(State, "fill_fn"),
                .write_fn = jit_off + @offsetOf(State, "write_fn"),''')
    edit(memory, '    fill_fn: u64,', '    fill_fn: u64,\n    write_fn: ?u64 = null,')
    edit(memory, 'return refill and e.table and tlb_off == at.tlb_r;',
         'return e.table and (if (tlb_off == at.tlb_r) refill else at.write_fn != null);')
    edit(memory, 'pub fn call(e: *Emit, req: u64) void {',
         'pub fn call(e: *Emit, req: u64, index: u64) void {')
    edit(memory, '2, at.fill_fn) else e.mem(W.i64_load, 3, at.fill_fn);',
         '2, index) else e.mem(W.i64_load, 3, index);')
    edit(memory, '            call(e, size);',
         '            call(e, size, if (tlb_off == at.tlb_r) at.fill_fn else at.write_fn.?);')
    edit(jc, 'Tlb.call(e, size | v29.may_split);',
         'Tlb.call(e, size | v29.may_split, jit_off + @offsetOf(State, "fill_fn"));')
    edit(jc, 'if (kind == .split and Tlb.fills(e, tlb_off))',
         'if (kind == .split and tlb_off == tlb_r_off and Tlb.fills(e, tlb_off))')

    # Keep the original 16 KiB budget. A full PC tag avoids false matches
    # even when different address spaces use the same low bits.
    section(memory, '/// Block pcs hash', '/// What a check covers:', '''pub const n_marks = 1024;
pub const Mark = extern struct {
    pc: u64 = 0,
    // Window number and a saturating five-bit count.
    state: u64 = 0,

    pub fn active(m: Mark, pc: u64, icount: u64) bool {
        return m.pc == pc and m.state & 31 >= span_limit and
            (icount >> window_shift) -% (m.state >> 5) < (1 << 14);
    }

    pub fn straddled(m: *Mark, pc: u64, icount: u64) bool {
        if (m.active(pc, icount)) return true;
        const window = icount >> window_shift;
        if (m.pc != pc or m.state >> 5 != window) {
            m.* = .{ .pc = pc, .state = window << 5 };
        }
        m.state += 1;
        return m.state & 31 == span_limit;
    }
};

pub fn markIndex(pc: u64) usize {
    return @intCast(((pc >> 2) ^ (pc >> 14)) & (n_marks - 1));
}

''')
    edit(jc, 'spans: [v29.n_marks]u32,', 'spans: [v29.n_marks]v29.Mark,')
    edit(jc, 'v29.straddled(&st.spans[v29.markIndex(lastBlock(cpu).pc)], cpu.icount)',
         'st.spans[v29.markIndex(lastBlock(cpu).pc)].straddled(lastBlock(cpu).pc, cpu.icount)')
    edit(jc, 'if (st.spans[v29.markIndex(cpu.priv.blocks[x].pc)] == v29.narrow)',
         'const pc = cpu.priv.blocks[x].pc;\n                if (st.spans[v29.markIndex(pc)].active(pc, cpu.icount))')
    # Adjust the generated v29 regression for the new, finite lifetime.
    for path in (tree / 'kw-v29-mem-test.zig', jit / 'kw-v29-mem-test.zig'):
        edit(path, 'var mark: u32 = 0;', 'var mark: v29.Mark = .{};')
        edit(path, 'v29.straddled(&mark, ', 'mark.straddled(4, ', 4)
        section(path, '    try t.expectEqual(v29.narrow, mark);', '    try t.expect(v29.markIndex(',
                '''    try t.expect(mark.active(4, 1 << 40));
    try t.expect(!mark.straddled(4, 1 << 50));
    try t.expect(!mark.active(4, 1 << 50));
''')
        edit(path, 'try t.expectEqual(v29.narrow, st.spans[v29.markIndex(pc0)]);',
             'try t.expect(st.spans[v29.markIndex(pc0)].active(pc0, p.m[0].cpu.icount));')

if objc:
    # Validate and mark every instruction we now bypass, including all
    # eight words after the first loop. loops() also runs on revalidation.
    before(interp, '};\nconst send_len = 21;', '''    0x8b0b114d, 0x8b0c114c, 0xa8ff25b1, 0xeb01013f, 0x54fffec0, 0xf100013f, 0xfa4c11a0, 0x54ffff68,
''')
    edit(jit / 'kw-v27-leaf-test.zig', 'tier.objc.send_words ++ wrap', 'tier.objc.send_words ++ wrap[8..].*')
    for path in (tree / 'kw-v29-objc-fp-test.zig', jit / 'kw-v29-objc-fp-test.zig'):
        edit(path, '''"hit past the array's start", .fast = false''',
             '''"hit past the array's start", .fast = true''')
    edit(interp, '    var at = buckets + (first << 4);', '''    const start = buckets + (first << 4);
    var at = start;
    var index = first;''')
    edit(interp, '''        if (key == 0 or at < buckets or more + 6 > room) return 0; // a miss, or on from the last bucket''',
         '''        if (key == 0) return 0;
        // The post-index LDP has already decremented x13. Two ADDs
        // precede the second loop, which keeps the first address in x12.
        if (at +% 16 == buckets) {
            at = buckets + ((cache >> 48) << 4);
            index = start;
            more += 2;
        }
        if (at == start or more + 6 > room) return 0;''')
    edit(interp, '    x[12] = first;', '    x[12] = index;')
    register('objc_fn', '@import("../a64/objc.zig").jitObjc')
    before(interp, 'fn read(cpu: *Cpu, va: u64)', '''/// The same transactional fast paths as run(), without an op pointer
/// (the off-thread emitter owns a different copy of the ops). No change
/// on failure. The caller has already charged through the BR/RET.
pub fn jitObjc(x: u64, cpu: u64, which: u64, room: u64) callconv(.c) u64 {
    const p: *Cpu = @ptrFromInt(cpu);
    const regs: [*]u64 = @ptrFromInt(x);
    const n: u8 = @truncate(which >> 2);
    const done = switch (@as(Fast, @enumFromInt(which & 3))) {
        .none => unreachable,
        .send => send(p, regs, room),
        .retain => retain(p, regs, n),
        .release => release(p, regs, n),
    };
    if (done == 0) return ~@as(u64, 0);
    @as(*u32, @ptrCast(regs + ops.nzcv_slot)).* = 0b0110 << 28;
    return room - (done >> 8);
}

''')
    # On a lowered engine the host pointer is a memory32 operand, even
    # though the guest VA, TBI tag and complete VPN remain 64 bits.
    before(interp, 'fn read(cpu: *Cpu, va: u64)', """inline fn probeAt(cpu: *Cpu, va: u64, comptime size: u64, comptime write: bool) ?u64 {
    const jc = @import("../emu/jitcore.zig");
    if (jc.enabled and cpu.priv.jit.caps & jc.cap_mem32 != 0) {
        const tlb = if (write) &cpu.priv.tlb_w else &cpu.priv.tlb_r;
        const low: u32 = @truncate(va);
        const entry = &tlb[(low >> 12) & (tlb.len - 1)];
        if (entry.tag != (va +% (size - 1)) >> 12) return null;
        return low +% @as(u32, @truncate(entry.add));
    }
    return if (write) cpu.writeFast(va, size) else cpu.readFast(va, size);
}

""")
    edit(interp, 'cpu.readFast(va, 8)', 'probeAt(cpu, va, 8, false)')
    edit(interp, 'cpu.readFast(at, 16)', 'probeAt(cpu, at, 16, false)')
    edit(interp, 'cpu.writeFast(obj, 8)', 'probeAt(cpu, obj, 8, true)')
    # Hosts without a table still get v29's in-module implementation.
    # Reuse the native memory32 operands and full-width tags for this path.
    section(compiled, 'const dtlb_mask:', 'fn binary(', '')
    section(compiled, '    e.set(cm.l_va);\n    e.get(jc.l_cpu);', '\n}\n\n/// objc.send:', '''    e.set(cm.l_va);
    Emit.Tlb.miss(e, tlb, size);
    e.hintBr(false);
    e.uleb(depth);
    Emit.Tlb.host(e, tlb, null);''')
    edit(compiled, '''    e.set(cm.l_va);
    e.get(jc.l_jl);''', '''    e.tee(l_new); // the first bucket address
    e.set(cm.l_va);
    e.get(jc.l_jl);''')
    section(compiled, '    // The next bucket:', '    e.op(W.br);\n    e.uleb(1);', '''    e.get(l_key);
    e.op(W.i64_eqz);
    binary(e, l_left, 6, W.i64_lt_u);
    e.op(W.i32_or);
    e.hintBr(false);
    e.uleb(2);
    binary(e, l_left, 6, W.i64_sub);
    e.set(l_left);
    e.get(cm.l_va);
    binary(e, l_cache, 0xffff_ffff_ffff, W.i64_and);
    e.op(W.i64_eq);
    e.open(W.@"if", W.void_t);
    binary(e, l_left, 2, W.i64_lt_u);
    e.hintBr(false);
    e.uleb(3);
    binary(e, l_left, 2, W.i64_sub);
    e.set(l_left);
    e.get(l_new);
    e.set(l_first); // x12 becomes the first bucket's address
    binary(e, l_cache, 0xffff_ffff_ffff, W.i64_and);
    binary(e, l_cache, 48, W.i64_shr_u);
    e.k64(4);
    e.op(W.i64_shl);
    e.op(W.i64_add);
    e.set(cm.l_va);
    e.op(W.@"else");
    binary(e, cm.l_va, 16, W.i64_sub);
    e.set(cm.l_va);
    e.close();
    e.get(cm.l_va);
    e.get(l_new);
    e.op(W.i64_eq);
    e.hintBr(false);
    e.uleb(2);
''')
    # The helper commits directly to kw_regs. Only inputs changed in this
    # module need spilling and only locally live outputs need reloading.
    before(compiled, '/// What follows op k of', '''fn input(e: *Emit, slot: u8) void {
    if (e.use.?.write & (@as(u32, 1) << @intCast(slot)) == 0) return;
    e.get(jc.l_x);
    e.addr();
    cm.get(e, slot);
    e.mem(W.i64_store, 3, cm.off(slot));
}

fn shared(e: *Emit, fast: objc.Fast, n: u8) void {
    if (fast == .send) {
        input(e, 0);
        input(e, 1);
    } else input(e, n);
    e.get(jc.l_x);
    e.get(jc.l_cpu);
    e.k64(@intFromEnum(fast) | (@as(u64, n) << 2));
    e.get(jc.l_jl);
    e.callCpu("objc_fn", false);
    e.tee(l_left);
    e.k64(0);
    e.op(W.i64_lt_s);
    guard(e);
    e.get(l_left);
    e.set(jc.l_jl);
    const outputs: u32 = switch (fast) {
        .send => 0x3fe00, // x9..17
        .retain => 0x30003,
        .release => 0x30007,
        .none => unreachable,
    };
    const u = e.use.?;
    var reload = (u.read | u.write) & outputs;
    while (reload != 0) : (reload &= reload - 1) {
        const slot: u8 = @ctz(reload);
        e.get(jc.l_x);
        e.addr();
        e.mem(W.i64_load, 3, cm.off(slot));
        cm.set(e, slot);
    }
    if (u.flags_read or u.flags_write) {
        e.k64(0b0110 << 28);
        e.set(cm.l_nzcv);
    }
}

''')
    edit(compiled, '''    if (fast == .send) send(e) else count(e, o[k + 1].b, fast == .release);
    e.k64(0b0110 << 28); // the last CMP was equal
    commit(e, ops.nzcv_slot);''', '''    if (e.table) {
        shared(e, fast, if (fast == .send) 0 else o[k + 1].b);
    } else {
        if (fast == .send) send(e) else count(e, o[k + 1].b, fast == .release);
        e.k64(0b0110 << 28);
        commit(e, ops.nzcv_slot);
    }''')

if delta:
    # Track only known PC operands. The elected base must dominate all
    # paths, including v2 direct entries and side exits. Compact a body
    # only if the total savings pay for its initializer, then rebase the
    # branch hints before v27's dense-local pass. No extra module buffer.
    edit(jit / 'common.zig', 'pub const n_br = 4;', '''pub const n_br = 3;
pub const l_pc_base = l_br + n_br;''')
    edit(jit / 'common.zig', 'l_br + n_br == l_mem', 'l_pc_base + 1 == l_mem')
    edit(jit / 'common.zig', "29..32   l_br + 0..3: branch.zig's", "29..31   l_br + 0..2: branch.zig's; 32: PC base")
    before(emit, '    locals_at: usize = 0,', '''    pcs: PcSites = .{},
''')
    before(emit, '/// One group of i64 locals,', '''const PcSites = struct {
    const Site = struct { at: u32, delta: i16, bytes: u8, saved: u8 };
    sites: [96]Site = undefined,
    count: usize = 0,
    first: usize = 0,
    hint: usize = 0,
    base: u64 = 0,
    cost: usize = 0,
    saved: usize = 0,
};

pub fn beginPcs(e: *Emit) void {
    e.x.pcs = .{ .first = e.pos, .hint = e.hints.count };
}

pub fn pcConstant(e: *Emit, value: u64) void {
    const at = e.pos;
    e.k64(value);
    const p = &e.x.pcs;
    if (!e.ok or p.count == p.sites.len or value < 1 << 28 or value >= 1 << 48) return;
    if (p.count == 0) {
        p.base = value;
        p.cost = e.pos - at + 2; // i64.const base, local.set
    }
    const diff: i64 = @bitCast(value -% p.base);
    if (diff < -8192 or diff > 8191) return;
    const size: usize = if (diff == 0) 2 else if (diff >= -64 and diff <= 63) 5 else 6;
    if (e.pos - at <= size) return;
    const saved = e.pos - at - size;
    p.sites[p.count] = .{ .at = @intCast(at), .delta = @intCast(diff),
        .bytes = @intCast(e.pos - at), .saved = @intCast(saved) };
    p.count += 1;
    p.saved += saved;
}

/// The original constants are always longer than the replacements. The
/// write cursor only catches the read cursor after moving the prefix up.
fn finishPcs(e: *Emit) void {
    const p = &e.x.pcs;
    if (p.saved <= p.cost) return;
    const end = e.pos;
    var hint = p.hint;
    var saved: usize = 0;
    var src = p.sites[0].at;
    const dest: [*]volatile u8 = e.buf;
    e.pos = src;
    for (p.sites[0..p.count]) |site| {
        while (hint < e.hints.count and e.hints.entries[hint] >> 1 < site.at) : (hint += 1)
            e.hints.entries[hint] = @intCast(e.hints.entries[hint] + 2 * p.cost - 2 * saved);
        while (src < site.at) : (src += 1) {
            dest[e.pos] = e.buf[src];
            e.pos += 1;
        }
        src += site.bytes;
        e.ops(&.{ W.local_get, cm.l_pc_base });
        if (site.delta != 0) {
            e.ops(&.{W.i64_const});
            e.sleb(site.delta);
            e.ops(&.{W.i64_add});
        }
        saved += site.saved;
    }
    while (hint < e.hints.count) : (hint += 1)
        e.hints.entries[hint] = @intCast(e.hints.entries[hint] + 2 * p.cost - 2 * saved);
    while (src < end) : (src += 1) {
        dest[e.pos] = e.buf[src];
        e.pos += 1;
    }
    var i = e.pos;
    while (i > p.first) {
        i -= 1;
        dest[i + p.cost] = e.buf[i];
    }
    e.pos = p.first;
    e.k64(p.base);
    e.set(cm.l_pc_base);
    e.pos = end - saved + p.cost;
}

''')
    before(emit, '    _ = region; // the region locals', '''    e.x.pcs = .{ .hint = e.hints.count };
    defer e.x.pcs.first = e.pos;
''')
    before(jc, '            e.use = &use;\n            if (@hasDecl(I, "preGuard")) I.preGuard(&e, use);', '            I.beginPcs(&e);\n')
    before(jc, '                // l_next = 2 pos + unchecked;', '                I.beginPcs(&e);\n')
    before(emit, '    const first = jc.l_jl + 1;', '    finishPcs(e);\n')
    edit(jc, '''            e.patch(body);
            I.emitHelpers(&e);''', '''            I.emitHelpers(&e);
            e.patch(body);''')
    before(jc, '            pub fn k64(e: *Emit, v: u64) void {', '''            pub fn guestPc(e: *Emit, value: u64) void {
                I.pcConstant(e, value);
            }
''')
    for path, values in ((jc, ('npc', 'rg.block(t).pc', 'b.end_pc')),
                         (jit / 'branch.zig', ('o.imm', 'at.b.end_pc', 'ret_pc', 'link(o)')),
                         (emit, ('at.pc',))):
        for value in values:
            old = f'e.k64({value});'
            edit(path, old, f'e.guestPc({value});', max(1, read(path).count(old)))

# The six equality tests and branch hints now live in jitChainOut.
if chain:
    path = jit / 'kw-v27-codegen-test.zig'
    edit(path, 'if (cg.dense) @as(usize, 14) else if (last == ret)',
         'if (cg.dense) (if (n == 1) @as(usize, 8) else 14) else if (last == ret)')
    edit(path, '6 + (if (n == 1) 0 else n * per), stats.eq',
         'if (n == 1) 0 else n * per, stats.eq')
    edit(path, 'stats.likely >= 4 and stats.unlikely >= 4',
         'stats.likely == 0 and stats.unlikely >= (if (n == 1) @as(usize, 1) else 4)')

if mem:
    edit(jit.parent / 'machine.zig', '    fn slot(m: *Machine,', '    pub fn slot(m: *Machine,')

name = 'kw-v30-opt-test.zig'
tests = (Path(__file__).parent / name).read_text()
if not xfer:
    tests = tests.replace('const hash_enabled = true;', 'const hash_enabled = false;')
files[tree / name] = tests
files[jit / name] = tests.replace('src/emu/', '../../emu/')
files[jit / 'tests.zig'] = read(jit / 'tests.zig') + '''
comptime {
    _ = @import("kw-v30-opt-test.zig").Integration(mach, tier, kwemu, jc, @import("emit.zig"), @import("kw-v27-leaf-test.zig"));
}
'''

for path, source in files.items():
    path.write_text(source)
print(f'Applied kw-v30-opt (chain={chain}, objc={objc}, hash={xfer}, mem={mem}, delta={delta}, keep={keep})')
