# SPDX-License-Identifier: GPL-2.0-only
"""Apply after kw-v30-opt.py, before kw-v26-emitter.py.

Only a decoded, validated b_far can opt into a shortcut. Keep the original
ops executable for cold entries, short budgets, faults and failed probes.
"""
import os
from pathlib import Path
import sys


def flag(name):
    key = 'KW_V30_' + name
    value = os.environ.get(key, '1')
    if value not in ('0', '1'):
        raise ValueError(f'{key} must be 0 or 1')
    return value == '1'


preopt, rc, fp = map(flag, ('OBJC_PREOPT', 'OBJC_RC_FAST', 'FP_EXTRA'))
if not (preopt or rc or fp):
    sys.exit(0)

tree = Path(sys.argv[1]).resolve()
if (tree / 'src/jit-emitter.zig').exists():
    raise ValueError('Run kw-v30-objc-preopt.py before kw-v26-emitter.py')
a64 = tree / 'src/a64'
jit = a64 / 'jit'
jc = tree / 'src/emu/jitcore.zig'
tier = a64 / 'tier.zig'
interp = a64 / 'objc.zig'
compiled = jit / 'objc.zig'
branch = jit / 'branch.zig'
vec = jit / 'vec.zig'
generic = jit / 'generic.zig'
files = {}


def read(path):
    if path not in files:
        files[path] = path.read_text()
    return files[path]


def edit(path, old, new):
    source = read(path)
    if source.count(old) != 1:
        raise ValueError(f'{path}: expected one occurrence of {old!r}')
    files[path] = source.replace(old, new)


def before(path, anchor, code):
    edit(path, anchor, code + anchor)


def section(path, start, end, new):
    source = read(path)
    i = source.index(start)
    edit(path, source[i:source.index(end, i)], new)


files[a64 / 'objc26.zig'] = '''// SPDX-License-Identifier: GPL-2.0-only
//! iOS 26 shared cache. Only the two PC-relative address pairs relocate.
pub const fp = FLOAT;
pub const preopt = PREOPT;
pub const rc = RC;
pub const tail = [_]u32{
    0x927fd56a, 0xd503201f, 0x90000009, 0x91000129, 0xcb09002c,
    0xd377fd71, 0x1ad12589, 0xd37cfd71, 0xd28fffeb, 0x9ad1256b,
    0x8a0b0129, 0xf8697951, 0xeb51999f, 0x54000081, 0x937e9631,
    0xcb110211, 0xd61f0220, 0xf85f0149, 0x8b090210, 0x17ffffd4,
    0x540001a0, 0x9240080a, 0x9377fc0b, 0xf1001d5f, 0x9a8a016c,
    0x9000000a, 0xf940014a, 0x8b0c0d4a, 0xf940014e, 0xaa0e03f0,
    0xf2f1f3aa, 0xd503201f, 0x17ffffc6,
    0xd2800001, 0x2f00e400, 0x2f00e401, 0x2f00e402, 0x2f00e403, 0xd65f03c0,
};

pub fn matches(offset: usize, word: u32) bool {
    const fixed: u32 = switch (offset) {
        0x8c, 0xe8 => 0x9f00_001f,
        0x90, 0xec => 0xffc0_03ff,
        else => 0xffff_ffff,
    };
    return word & fixed == tail[(offset - 0x84) / 4];
}

pub fn address(pc: u64, adrp: u32, use: u32, scale: u6) u64 {
    const bits: u21 = @truncate((adrp >> 5 & 0x7ffff) << 2 | (adrp >> 29 & 3));
    const delta: u64 = @bitCast(@as(i64, @as(i21, @bitCast(bits))) << 12);
    return (pc & ~@as(u64, 4095)) +% delta +% (@as(u64, use >> 10 & 4095) << scale);
}

pub fn tag(obj: u64) u64 {
    return if (obj & 7 == 7) @bitCast(@as(i64, @bitCast(obj)) >> 55) else obj & 7;
}

pub fn index(off: u64, cache: u64) u64 {
    const shifted = @as(u32, @truncate(off)) >> @as(u5, @truncate(cache >> 55));
    return shifted & mask(cache);
}

pub fn mask(cache: u64) u64 {
    return @as(u64, 0x7fff) >> @intCast(cache >> 60);
}

pub fn imp(class: u64, entry: u64) u64 {
    return class -% @as(u64, @bitCast(@as(i64, @bitCast(entry << 26)) >> 24));
}
'''.replace('PREOPT', str(preopt).lower()).replace('RC', str(rc).lower()).replace('FLOAT', str(fp).lower())

if preopt or rc:
    compact = 'pub fn jitObjc(' in read(interp)
    before(interp, 'const Cpu = kwemu.Cpu;', '''const ext = @import("objc26.zig");
''')
    # c of B.cond, imm of NOP and BR are unused by the original instructions.
    # This keeps all metadata in the copied ops, including for worker emission.
    edit(interp, 'pub fn recognize(raw: []const u32, va: u64, l: *kwemu.Leaf) Fast {',
         '''pub fn recognize(raw: []const u32, va: u64, l: *kwemu.Leaf, o: []ops.Op, leaves: anytype) Fast {
    const fast = identify(raw, va, l);
    if (fast == .send and ext.preopt) {
        if (tail(va, l.host)) |t| {
            o[2].c = 1;
            o[7].imm = t.base;
            o[21].imm = t.table;
            l.mask |= kwemu.chunkMask((va & 4095) + 0x84, 0x120 - 0x84);
        }
    } else if (ext.rc and (fast == .retain or fast == .release)) {
        // Both branch immediates have already been sign extended by ops.decode.
        // They need not target the same RET, nor even the same page.
        if (leaves.verifyReturn(o[2].imm)) o[2].c |= 1;
        if (leaves.verifyReturn(o[9].imm)) o[2].c |= 2;
    }
    return fast;
}

const Tail = struct { base: u64, table: u64 };

fn tail(va: u64, page: u64) ?Tail {
    const at = va & 4095;
    if (at + 0x120 > 4096) return null;
    var result: Tail = undefined;
    var adrp: u32 = 0;
    for (0..ext.tail.len) |i| {
        const off = 0x84 + 4 * i;
        const word = Cpu.hostRead(u32, page + at + off);
        if (!ext.matches(off, word)) return null;
        switch (off) {
            0x8c, 0xe8 => adrp = word,
            0x90 => result.base = ext.address(va +% 0x8c, adrp, word, 0),
            0xec => result.table = ext.address(va +% 0xe8, adrp, word, 3),
            else => {},
        }
    }
    return result;
}

/// Revalidate the extra words on their own leaf, including relocated immediates.
pub fn current(o: [*]const ops.Op, va: u64, page: u64) bool {
    const fast: Fast = @enumFromInt(o[0].a >> 5 & 3);
    if (fast == .none) return true;
    const pc = o[0].imm;
    if (fast == .send) {
        if (pc >> 12 != va >> 12) return true;
        if (!loops(pc, page)) return false;
        if (!ext.preopt or o[2].c == 0) return true;
        const t = tail(pc, page) orelse return false;
        return o[7].imm == t.base and o[21].imm == t.table;
    }
    if (ext.rc) for ([_]usize{ 2, 9 }, 0..) |k, bit| {
        const addr = o[k].imm;
        if (o[2].c & (@as(u8, 1) << @intCast(bit)) != 0 and addr >> 12 == va >> 12 and
            Cpu.hostRead(u32, page + (addr & 4095)) != 0xd65f03c0) return false;
    };
    return true;
}

fn identify(raw: []const u32, va: u64, l: *kwemu.Leaf) Fast {''')
    edit(tier, 'if (op.h == .b_far and op.a >> 5 & 3 == @intFromEnum(objc.Fast.send) and pc & ~page_mask == va and !objc.loops(pc, page)) return false;',
         'if (op.h == .b_far and !objc.current(arena + at + k, va, page)) return false;')
    before(tier, '    /// The record of the page of `t`', '''    pub fn verifyReturn(l: *Leaves, t: u64) bool {
        const old = l.n;
        // A verified RET may be the very first word of an existing
        // leaf, where ordinary block decoding would stop at the boundary.
        const r = for (l.rec[0..old]) |*rec| {
            if (rec.va == t & ~page_mask) break rec;
        } else l.enter(t, 1) orelse return false;
        if (Cpu.hostRead(u32, r.host + (t & page_mask)) != 0xd65f03c0) {
            l.n = old;
            return false;
        }
        r.mask |= kwemu.chunkMask(t & page_mask, 4);
        return true;
    }

''')
    edit(tier, 'objc.recognize(raw[k + 1 .. ninsn], op.imm, l)',
         'objc.recognize(raw[k + 1 .. ninsn], op.imm, l, o[k..ninsn], &leaves)')
    if rc:
        # checkLeaves sees only the ops, never the source CPU's Leaf records.
        edit(branch, '''    for (jit.ops(e.cpu(), at.b)[at.k..]) |x| {
        if (x.h != .b_far) continue;
        const page = x.imm >> 12;
        if (std.mem.indexOfScalar(u64, pages[0..n], page) != null) continue;
''', '''    const body = jit.ops(e.cpu(), at.b)[at.k..];
    for (body) |x| {
        if (x.h != .b_far) continue;
        const page = x.imm >> 12;
        if (std.mem.indexOfScalar(u64, pages[0..n], page) != null) continue;
        pages[n] = page;
        n += 1;
    }
    // recognize appends validated RET pages after all ordinary leaves.
    if (n < o.b) for (body, 0..) |x, i| {
        if (x.h != .b_far or x.a >> 5 & 3 < 2) continue;
        for ([_]usize{ 2, 9 }, 0..) |k, bit| {
            if (body[i + 2].c & (@as(u8, 1) << @intCast(bit)) == 0) continue;
            const page = body[i + k].imm >> 12;
            if (std.mem.indexOfScalar(u64, pages[0..n], page) != null) continue;
            pages[n] = page;
            n += 1;
        }
    };
    std.debug.assert(n == o.b);
    for (pages[0..n], 0..) |page, index| {
''')
        edit(branch, 'at.k + o.c + n * kwemu.leaf_slots', 'at.k + o.c + index * kwemu.leaf_slots')
        edit(branch, '''        if (n != 0) e.op(W.i32_or);
        pages[n] = page;
        n += 1;
    }
    std.debug.assert(n == o.b);''', '''        if (index != 0) e.op(W.i32_or);
    }''')

    # The helper uses the same four-i64 ABI as the other CPU calls. A block
    # location is a (member, op) pair, never a pointer into an emitter's arena.
    if not compact:
        before(jc, '    fill_fn: u64,', '    objc_fn: u64,\n')
        before(jc, '    if (v29.refill) st.fill_fn = @intFromPtr(&Cpu.jitReadFill);',
               '    st.objc_fn = @intFromPtr(&@import("../a64/objc.zig").jitObjcExtended);\n')
        if 'pub fn callCpu(' not in read(jc):
            before(jc, '            /// Call the kwemu function at table index', '''            pub fn callCpu(e: *Emit, comptime field: []const u8, tail_call: bool) void {
                const off = jit_off + @offsetOf(State, field);
                e.get(l_cpu);
                e.addr();
                if (e.mem32) e.mem(W.i32_load, 2, off) else e.mem(W.i64_load, 3, off);
                e.op(if (tail_call) 0x13 else W.call_indirect);
                e.uleb(0);
                e.uleb(0);
            }
''')
        before(interp, 'fn read(cpu: *Cpu, va: u64)', '''inline fn probeAt(cpu: *Cpu, va: u64, comptime len: u64, comptime write: bool) ?u64 {
    return if (write) cpu.writeFast(va, len) else cpu.readFast(va, len);
}

''')
    section(interp, '/// Run what follows', '/// The ops of a fast path', '''/// Low byte: ops to skip before BR/RET. Signed high bits: difference
/// from the original block charge, including a refund for short returns.
fn charge(len: u64, actual: u64) u64 {
    return (len - 1) | ((actual -% len) << 8);
}

pub fn adjust(room: u64, done: u64) u64 {
    return room -% @as(u64, @bitCast(@as(i64, @bitCast(done)) >> 8));
}

fn execute(cpu: *Cpu, x: [*]u64, fast: Fast, n: u8, flags: u8, o: ?[*]const ops.Op, room: u64) u64 {
    const nzcv: *u32 = @ptrCast(x + ops.nzcv_slot);
    if (ext.rc and fast != .send and flags != 0) {
        const obj = x[n];
        const len: u64 = if (fast == .retain) retain_words.len else release_words.len;
        if (@as(i64, @bitCast(obj)) <= 0) {
            if (flags & 1 == 0) return 0;
            x[0] = obj;
            nzcv.* = if (obj == 0) 0x40000000 else 0x80000000;
            return charge(len, 3);
        }
        if (flags & 2 != 0) return count(cpu, x, n, fast, len);
    }
    const done = switch (fast) {
        .none => unreachable,
        .send => send(cpu, x, room, o),
        .retain => retain(cpu, x, n),
        .release => release(cpu, x, n),
    };
    if (done != 0) nzcv.* = 0b0110 << 28;
    return done;
}

pub noinline fn run(cpu: *Cpu, x: [*]u64, o: [*]const ops.Op, room: u64) u64 {
    const fast: Fast = @enumFromInt(o[0].a >> 5 & 3);
    const done = execute(cpu, x, fast, o[1].b, o[2].c, if (o[2].c != 0) o else null, room);
    if (builtin.is_test and done != 0) taken[@intFromEnum(fast)] += 1;
    return done;
}

''')
    if compact:
        section(interp, '/// The same transactional fast paths', 'inline fn probeAt(', '')
    before(interp, 'inline fn probeAt(', '''pub fn jitObjc(x: u64, cpu: u64, which: u64, room: u64) callconv(.c) u64 {
    const p: *Cpu = @ptrFromInt(@as(usize, @intCast(cpu)));
    const regs: [*]u64 = @ptrFromInt(@as(usize, @intCast(x)));
    const fast: Fast = @enumFromInt(which & 3);
    const flags: u8 = @truncate(which >> 8);
    var o: ?[*]const ops.Op = null;
    if (ext.preopt and fast == .send and flags != 0) {
        const jc = @import("../emu/jitcore.zig");
        if (jc.enabled) {
            const member: usize = @intCast(which >> 24);
            const k: usize = @intCast(which >> 16 & 255);
            const op = p.priv.jit.member_op[jc.lastSlot(p)][member];
            o = p.opArena(ops.Op) + p.opIndex(op) + k;
        }
    }
    const done = execute(p, regs, fast, @intCast(which >> 2 & 31), flags, o, room);
    if (done == 0) return ~@as(u64, 0);
    return adjust(room, done);
}

''')
    edit(tier, '''        const passes = cap - r.left;
        left -= passes;''', '''        // A short ObjC return can refund part of the precharged pass.
        const passes = cap -| r.left;
        left = left - cap + r.left;''')
    edit(a64 / 'opexec.zig', '''                    o += done & 0xff;
                    left -= done >> 8;''', '''                    left = objc.adjust(left, done);
                    const nil = done != 0 and o[0].a >> 5 & 3 == @intFromEnum(objc.Fast.send) and x[0] == 0;
                    o += done & 0xff;
                    if (nil) {
                        o += 1; // the charged terminator was RET, not BR x17
                        x[ops.zr] = x[30];
                        break :blk .done;
                    }''')

    # Share v29's backwards probes or Wave 1C's wrapping loop unchanged.
    edit(interp, '    const sel = x[1];\n', '')
    edit(interp, '    var more: u64 = 0;', '    var more = extra;')
    edit(interp, '    x[15] = class;', '    x[15] = original;')
    section(interp, 'fn send(cpu:', '    const buckets = cache & 0xffff_ffff_ffff;', '''fn send(cpu: *Cpu, x: [*]u64, room: u64, o: ?[*]const ops.Op) u64 {
    const obj = x[0];
    const sel = x[1];
    var isa: u64 = undefined;
    var original: u64 = undefined;
    var extra: u64 = 0;
    if (@as(i64, @bitCast(obj)) > 0) {
        isa = read(cpu, obj) orelse return 0;
        original = isa & 0x7f_ffff_ffff_fff8;
    } else {
        if (!ext.preopt or o == null) return 0;
        if (obj == 0) {
            x[1] = 0;
            const regs: *c.Regs = @ptrCast(@alignCast(x));
            inline for (0..4) |i| regs.v[i] = 0;
            return charge(send_len, 9);
        }
        // CMP, B.LE, thirteen tagged instructions, then MOV x15,x16.
        extra = 8;
        if (room < extra) return 0;
        const table = read(cpu, o.?[21].imm) orelse return 0;
        isa = read(cpu, table +% (ext.tag(obj) << 3)) orelse return 0;
        original = isa;
    }
    var class = original;
    var cache = read(cpu, class +% 0x10) orelse return 0;
    while (cache & 1 != 0) {
        // Both arms at +0xb8 cost 17 instructions from +0x84. A miss
        // also re-executes LDR and TBNZ. Never mutate registers on a miss.
        if (!ext.preopt or o == null or room - extra < 6) return 0;
        const base = cache & 0x7f_ffff_ffff_fffe;
        const off = sel -% o.?[7].imm;
        const idx = ext.index(off, cache);
        const entry = read(cpu, base +% (idx << 3)) orelse return 0;
        if (entry >> 38 == off) {
            x[9] = idx;
            x[10] = base;
            x[11] = ext.mask(cache);
            x[12] = off;
            // x13 is untouched. x15 still names the original class.
            x[14] = isa;
            x[15] = original;
            x[16] = class;
            x[17] = ext.imp(class, entry);
            return charge(send_len, 27 + extra);
        }
        if (room - extra < 19) return 0;
        extra += 19;
        class +%= read(cpu, base -% 16) orelse return 0;
        cache = read(cpu, class +% 0x10) orelse return 0;
    }
''')
    if not compact:
        edit(interp, 'pub fn jitObjc(', 'pub fn jitObjcExtended(')
    # A read-only mapping suffices for an immortal. For ordinary objects
    # preserve the actual write probe and the exclusive CAS of v29.
    before(interp, 'fn retain(cpu:', '''fn count(cpu: *Cpu, x: [*]u64, n: u8, fast: Fast, len: u64) u64 {
    const obj = x[n];
    if (obj & 7 != 0) return 0;
    const writable = probeAt(cpu, obj, 8, true);
    const host = writable orelse probeAt(cpu, obj, 8, false) orelse return 0;
    const isa = Cpu.hostRead(u64, host);
    const class = Object.classOf(isa);
    const flags = read(cpu, class + 0x20) orelse return 0;
    if (flags & 4 == 0 or isa & 1 == 0) return 0;
    const nzcv: *u32 = @ptrCast(x + ops.nzcv_slot);
    if (isa >> 55 == 0) {
        x[0] = obj;
        if (fast == .release) x[2] = class;
        x[16] = isa;
        x[17] = 0;
        nzcv.* = 0; // positive ANDS, no later flag-setting instruction
        return charge(len, 10);
    }
    const object: Object = .{ .isa = isa, .at = @ptrFromInt(@as(usize, @intCast(writable orelse return 0))) };
    const done = if (fast == .retain) retainObject(x, obj, object) else releaseObject(x, obj, object);
    if (done != 0) nzcv.* = 0b0110 << 28;
    return done;
}

''')
    for kind in ('retain', 'release'):
        anchor = f'fn {kind}(cpu: *Cpu, x: [*]u64, n: u8) u64 {{\n    const obj = x[n];\n'
        edit(interp, anchor + '    const o = Object.of(cpu, obj) orelse return 0;',
             anchor + f'''    return {kind}Object(x, obj, Object.of(cpu, obj) orelse return 0);
}}

fn {kind}Object(x: [*]u64, obj: u64, o: Object) u64 {{''')

    if preopt:
        before(interp, '            o[21].imm = t.table;', '            o[21].c = 1; // BR x17 or, for nil only, RET\n')
        edit(branch, '        .br => cm.rd(o.b),',
             '        .br => if (o.c != 0) cm.rd(o.b).with(cm.rd(0)).with(cm.rd(30)) else cm.rd(o.b),')
        edit(branch, '''            cm.get(e, o.b);
            e.set(cm.l_npc);''', '''            cm.get(e, o.b);
            if (o.h == .br and o.c != 0) {
                cm.get(e, 30);
                cm.get(e, 0);
                e.op(W.i64_eqz);
                e.op(W.i32_eqz);
                e.op(W.select);
            }
            e.set(cm.l_npc);''')

    if compact:
        section(compiled, 'fn input(e:', '/// What follows op k of', '')
    before(compiled, '/// What follows op k of', '''fn shared(e: *Emit, o: []const Op, k: usize, b: *const kwemu.Block, fast: objc.Fast) void {
    const u = e.use.?;
    const n = if (fast == .send) 0 else o[k + 1].b;
    const flags = o[k + 2].c;
    const extended = flags != 0;
    const outputs: u32 = switch (fast) {
        .send => if (extended) 0x3fe02 else 0x3fe00,
        .retain => 0x30003,
        .release => 0x30007,
        .none => unreachable,
    };
    const inputs: u32 = if (fast == .send) 3 else @as(u32, 1) << @intCast(n);
    // A short return preserves some or all scratch registers. Include
    // locally dirty ones before reloading the union of possible outputs.
    var dirty = u.write & (inputs | if (extended) outputs else 0);
    while (dirty != 0) : (dirty &= dirty - 1) {
        const slot: u8 = @ctz(dirty);
        e.get(jc.l_x);
        e.addr();
        cm.get(e, slot);
        e.mem(W.i64_store, 3, cm.off(slot));
    }
    const member: u64 = if (e.rg) |rg| for (0..rg.n) |i| {
        if (rg.block(i) == b) break i;
    } else unreachable else 0;
    const loc: u64 = if (extended and fast == .send) member << 24 | @as(u64, k) << 16 else 0;
    e.get(jc.l_x);
    e.get(jc.l_cpu);
    e.k64(loc | @as(u64, flags) << 8 | @as(u64, n) << 2 | @intFromEnum(fast));
    e.get(jc.l_jl);
    e.callCpu("objc_fn", false);
    e.tee(l_left);
    e.k64(0);
    e.op(W.i64_lt_s);
    guard(e);
    e.get(l_left);
    e.set(jc.l_jl);
    var reload = (u.read | u.write) & outputs;
    while (reload != 0) : (reload &= reload - 1) {
        const slot: u8 = @ctz(reload);
        e.get(jc.l_x);
        e.addr();
        e.mem(W.i64_load, 3, cm.off(slot));
        cm.set(e, slot);
    }
    var vectors = (u.vread | u.vwrite) & 15;
    if (fast == .send and extended and vectors != 0) {
        cm.get(e, 0);
        e.op(W.i64_eqz);
        e.open(W.@"if", W.void_t);
        while (vectors != 0) : (vectors &= vectors - 1) cm.loadV(e, @ctz(vectors));
        e.close();
    }
    if (u.flags_read or u.flags_write) {
        if (fast != .send and extended) {
            e.get(jc.l_x);
            e.addr();
            e.mem(W.i64_load32_u, 2, cm.off(ops.nzcv_slot));
        } else e.k64(0b0110 << 28);
        e.set(cm.l_nzcv);
    }
}

''')
    # Noncompact mode keeps its inline implementation for unextended sites.
    section(compiled, '    if (e.table) {' if compact else '    if (fast == .send) send(e) else count(e,',
            '    e.op(W.br);\n    e.uleb(1);\n    e.close();\n    // Out of the region', '''    if (SHARED) {
        shared(e, o, k, b, fast);
    } else {
        if (fast == .send) send(e) else count(e, o[k + 1].b, fast == .release);
        e.k64(0b0110 << 28);
        commit(e, ops.nzcv_slot);
    }
'''.replace('SHARED', 'e.table' if compact else 'e.table and o[k + 2].c != 0'))

if fp:
    # QEMU -cpu max: unlike S/D under FZ, a half input flushed under
    # FZ16 does not raise IDC. This also applies to the slow FP helpers.
    arith = a64 / 'fparith.zig'
    edit(arith, '''//!    sign and raises UFC only (no IXC). Halves are never flushed (FZ16
//!    belongs to FEAT_FP16; conversions ignore it).''', '''//!    sign and raises UFC only (no IXC). FZ16 flushes half inputs
//!    without IDC. Conversions ignore FZ16.''')
    edit(arith, 'Halves are not flushed.', 'FZ16 flushes halves without raising IDC.')
    edit(arith, '''    if (!flushEnabled(B, fpcr)) return x;
    if (x & (P(B).inf) == 0 and x & P(B).mmask != 0) {
        fl.* |= IDC;''', '''    if (!flushEnabled(B, fpcr)) return x;
    if (x & (P(B).inf) == 0 and x & P(B).mmask != 0) {
        if (B != u16) fl.* |= IDC;''')
    old_tests = jit / 'tests.zig'
    edit(old_tests, '0x0001 -> 0 + IDC', '0x0001 -> 0 without IDC')
    edit(old_tests, '0 + 1.0 = 1.0 with IDC', '0 + 1.0 = 1.0 without IDC')
    edit(old_tests, '@as(u32, c64.FPSR_IDC), m.regs.fpsr & c64.FPSR_IDC',
         '@as(u32, 0), m.regs.fpsr & c64.FPSR_IDC')

    # v29 already decodes vector and indexed S/D FMLA and FMLS. Its fused
    # guard misses exact cancellations when neither factor is zero. A bounded
    # product is a multiple of the smallest subnormal, as is every addend.
    # A fused zero on that grid can only be exact. Preserve the existing
    # FZ, rounding, IXC and host-FMA checks.
    edit(vec, '''    isZeroMask(e, d_loc, dbl);
    e.vop(v128_and);
    isZeroMask(e, n_loc, dbl);
    isZeroMask(e, m_loc, dbl);
    e.vop(v128_or);
    e.vop(v128_and);
    e.vop(v128_or);''', '''    // A zero factor or |n|,|m| >= 2^-51 (S), 2^-485 (D).
    // The product grid is then at least 2^-148 or 2^-1074.
    for ([_]u32{ n_loc, m_loc }, 0..) |factor, i| {
        e.get(factor);
        e.vop(if (dbl) cm.S.f64x2_abs else cm.S.f32x4_abs);
        if (dbl) k64x2(e, 538 << 52) else k32x4(e, 76 << 23);
        e.vop(if (dbl) cm.S.f64x2_ge else cm.S.f32x4_ge);
        if (i != 0) e.vop(v128_and);
    }
    isZeroMask(e, n_loc, dbl);
    e.vop(v128_or);
    isZeroMask(e, m_loc, dbl);
    e.vop(v128_or);
    e.vop(v128_and);
    e.vop(v128_or);''')
    # Indexed H uses H:L:M for the lane, and only four bits for Rm.
    before(vec, '    if (opcode == 0b0001 or opcode == 0b0101 or opcode == 0b1001) {', '''    if (z == 0 and !u and (opcode == 0b0001 or opcode == 0b0101)) {
        const lane = (h << 2) | (l << 1) | @as(u8, @intFromBool(bit(raw, 20)));
        v.k = .fp_mla16;
        v.imm = raw;
        v.size = 1;
        v.feat = .asimdhp;
        v.m &= 15;
        v.x = @intFromBool(opcode == 0b0101);
        v.code = if (v.x == 1) cm.S.f32x4_relaxed_nmadd else cm.S.f32x4_relaxed_madd;
        v.bc = true;
        for (&v.bidx, 0..) |*b, i| b.* = lane * 2 + @as(u8, @intCast(i & 1));
        return v;
    }
''')
    edit(vec, '''    get(e, reg);
    vop(e, if (hi) op_ext[1][3] else op_ext[1][2]);''', '''    get(e, reg);
    unpackH4(e, hi, dst, t_ext, t_norm);
}

fn unpackH4(e: *Emit, hi: bool, dst: u32, t_ext: u32, t_norm: u32) void {
    vop(e, if (hi) op_ext[1][3] else op_ext[1][2]);''')
    edit(vec, '        h4ToF32x4(e, v.m, hi, lq + 1, lq + 4, lq + 5);',
         '        getM(e, v);\n        unpackH4(e, hi, lq + 1, lq + 4, lq + 5);')

    edit(generic, '        if (bits(raw, 13, 10) == 0b1000) return null; // compare', '''        if (raw & 0x0000_fc07 == 0x2000)
            return .{ .kind = .fcmp, .n = n, .m = m, .h = 2, .zero = raw & 8 != 0, .op = @intCast(bits(raw, 4, 4)), .fp16 = 1, .raw = raw };''')
    before(generic, '            if (f.kind == .fccmp) {\n                alu.cond', '''            if (f.fp16 != 0) return compareH(e, f, at);
''')
    before(generic, 'pub fn emit(e: *Emit, f: Fast, at: At)', '''/// Compare binary16 sign-magnitudes as signed integer keys. Both
/// zeros have key 0. Defer flushed operands and NaN exceptions to Arm.
fn compareH(e: *Emit, f: Fast, at: At) void {
    e.get(jc.l_x);
    e.addr();
    e.mem(W.i32_load, 2, fpcr_off);
    e.k32(@bitCast(c.FPCR_FZ16));
    e.op(W.i32_and);
    const a = cm.l_t;
    const b = a + 1;
    for ([_]u8{ f.n, f.m }, 0..) |reg, i| {
        if (i == 1 and f.zero) {
            e.k64(0);
            e.set(b);
            break;
        }
        cm.get(e, vlo(reg));
        e.k64(0x7fff);
        e.op(W.i64_and);
        e.tee(a + @as(u32, @intCast(i)));
        e.k64(0x7c00);
        e.op(W.i64_gt_u);
        e.op(W.i32_or);
    }
    e.hintIf(W.void_t, false);
    e.handBack(at.k, at.pc);
    e.close();
    for ([_]u8{ f.n, f.m }, 0..) |reg, i| {
        if (i == 1 and f.zero) break;
        const key = a + @as(u32, @intCast(i));
        e.k64(0);
        e.get(key);
        e.op(W.i64_sub);
        e.get(key);
        cm.get(e, vlo(reg));
        e.op(W.i32_wrap);
        e.k32(0x8000);
        e.op(W.i32_and);
        e.op(W.select);
        e.set(key);
    }
    e.k64(c.N);
    e.k64(c.Z | c.C);
    e.k64(c.C);
    e.get(a);
    e.get(b);
    e.op(W.i64_eq);
    e.op(W.select);
    e.get(a);
    e.get(b);
    e.op(W.i64_lt_s);
    e.op(W.select);
    e.set(cm.l_nzcv);
    alu.exactNow(e);
}

''')

    # Only the final cold arm, after the v29 finite and IXC checks. Never
    # use a Wasm-generated NaN payload. Invalid operations, DN, FZ and sNaNs
    # still use the original helper. Do not treat finite overflow as infinity.
    before(generic, 'fn fpFastColdScalar(e:', '''fn exceptionalD(e: *Emit, f: Fast, at: At) void {
    if (f.kind != .farith or f.h != 1 or (f.op != 1 and f.op != 2)) return fpSlow(e, f, at);
    const inf = 0x7ff0000000000000;
    const r = cm.l_t;
    // At least one infinite input and an ordered result, or a quiet NaN.
    for ([_]u8{ f.n, f.m }, 0..) |reg, i| {
        cm.get(e, vlo(reg));
        e.k64(0x7fffffffffffffff);
        e.op(W.i64_and);
        e.k64(inf);
        e.op(W.i64_eq);
        if (i != 0) e.op(W.i32_or);
    }
    e.getD(r);
    e.getD(r);
    e.op(W.f64_eq);
    e.op(W.i32_and);
    isNan(e, f.n, true);
    isNan(e, f.m, true);
    e.op(W.i32_or);
    e.op(W.i32_or);
    isSnan(e, f.n, true);
    isSnan(e, f.m, true);
    e.op(W.i32_or);
    e.get(jc.l_x);
    e.addr();
    e.mem(W.i32_load, 2, fpcr_off);
    e.k32(@bitCast(c.FPCR_DN | c.FPCR_FZ));
    e.op(W.i32_and);
    e.op(W.i32_or);
    e.op(W.i32_eqz);
    e.op(W.i32_and);
    e.open(W.@"if", W.void_t);
    cm.get(e, vlo(f.n));
    cm.get(e, vlo(f.m));
    e.get(r);
    isNan(e, f.m, true);
    e.op(W.select);
    isNan(e, f.n, true);
    e.op(W.select);
    cm.setScalar(e, vlo(f.d));
    e.op(W.@"else");
    fpSlow(e, f, at);
    e.close();
}

''')
    for ending in ('            e.close();\n        } else coldExactOrZero(e, f, at, dbl, ln, lm),',
                   '    e.close();\n    if (!dbl) e.close();\n    if (f64_fma_ixc) e.close();'):
        edit(generic, 'fpSlow(e, f, at);\n' + ending, 'exceptionalD(e, f, at);\n' + ending)
    for path in (tree / 'kw-v29-objc-fp-test.zig', jit / 'kw-v29-objc-fp-test.zig'):
        edit(path, 'is a NaN: only that op calls', 'propagates a quiet NaN inline')
        edit(path, '.v = &.{ nan, 1 }, .fpsr = c.FPSR_IXC, .calls = .every',
             '.v = &.{ nan, 1 }, .fpsr = c.FPSR_IXC, .calls = .none')

name = 'kw-v30-objc-preopt-test.zig'
tests = (Path(__file__).parent / name).read_text()
files[tree / name] = tests
files[jit / name] = tests.replace('src/a64/', '../')
files[jit / 'tests.zig'] = read(jit / 'tests.zig') + '''
comptime {
    _ = @import("kw-v30-objc-preopt-test.zig").Integration(mach, tier, kwemu, jc, @import("kw-v27-leaf-test.zig"));
}
'''

for path, source in files.items():
    path.write_text(source)
print(f'Applied kw-v30-objc-preopt (preopt={preopt}, rc={rc}, fp={fp})')
