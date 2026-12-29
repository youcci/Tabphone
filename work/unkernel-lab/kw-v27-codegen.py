# SPDX-License-Identifier: GPL-2.0-only
"""Patch a v26 kwemu tree, with or without kw-v26-baseline.py.

    python3 kw-v26-opt.py /engine
    python3 kw-v26-emitter.py /engine
    python3 kw-v27-codegen.py /engine

KW_V27_DENSE_LOCALS, KW_V27_PRECISE_INDIRECT and KW_V27_BRANCH_HINTS
are independent build switches (0 or 1, all default on). Can also run
before kw-v26-emitter.py to let that patch stamp the finished sources.
No descriptor, Cpu, State, import or export changes. Both emission paths
use the same region plan and the same final code section writer.

To exercise all eight builds, instead run
    python3 kw-v27-codegen.py --matrix /engine
on the v26 tree after kw-v26-emitter.py, with the vendor toolchain and
qemu-aarch64 on PATH. The runner needs jit-emitter.mjs and
test-v26-emitter.mjs next to this script. It only writes temporary trees.

wasm-supermerge.mjs currently rejects section 0, so a hinted module takes
the unmerged path. A merger can drop this custom section before rewriting
calls. Keeping it requires rebasing both function numbers and instruction
offsets after its call/global index rewrites. Disable hints for old mergers.
"""
import hashlib
import os
from pathlib import Path
import re
import sys


here = Path(__file__).resolve().parent
switches = ('DENSE_LOCALS', 'PRECISE_INDIRECT', 'BRANCH_HINTS')


def check_results(flags, lines):
    counts = (sum('= qemu' in s for s in lines),
              sum('lockstep' in s and '= qemu' in s for s in lines),
              sum('unit (wasm64+jit):' in s and ' 0 failed' in s for s in lines))
    if counts != (99, 11, 6):
        raise RuntimeError(f'{flags} QEMU, lockstep, wasm64 suites {counts}, expected (99, 11, 6)')
    # Pin the complete wire sizes, including optional hints, for the two
    # endpoints of the matrix on v26. Keys are (member count, BR register).
    sizes = {
        '000': {(24, 30): 6155, (32, 30): 7893, (24, 16): 14826, (32, 16): 23052},
        '111': {(24, 30): 2375, (32, 30): 2743, (24, 16): 2972, (32, 16): 3468},
    }
    if flags in sizes:
        rows = re.findall(r'v27 n=(\d+) reg=(\d+) .*? bytes=(\d+) hints=', ''.join(lines))
        observed = {(int(n), int(reg), int(size)) for n, reg, size in rows}
        if observed != {(n, reg, size) for (n, reg), size in sizes[flags].items()}:
            raise RuntimeError(f'{flags} unexpected v26 fixture sizes {sorted(observed)}')


def matrix(base):
    """Run the real engine tests and the v26 byte-comparison harness."""
    import itertools
    import shutil
    import subprocess
    import tempfile

    if not (base / 'src/jit-emitter.zig').is_file() or (base / 'src/emu/kwv27.zig').exists():
        raise ValueError('Expected a v26 tree with kw-v26-emitter.py applied')
    vendor = (base / 'vendor').resolve()
    opt = os.getenv('WASM_OPT', vendor / 'toolchain/binaryen/bin/wasm-opt')
    lower = [opt, '--enable-memory64', '--enable-bulk-memory', '--enable-sign-ext',
             '--enable-nontrapping-float-to-int', '--enable-mutable-globals', '--enable-threads',
             '--enable-simd', '--memory64-lowering', '--table64-lowering', '-O2']
    for flags in map(''.join, itertools.product('01', repeat=3)):
        env = dict(os.environ, **{'KW_V27_' + k: v for k, v in zip(switches, flags)})
        with tempfile.TemporaryDirectory(prefix='kw-v27-' + flags + '-') as tmp:
            root = Path(tmp) / 'engine'
            shutil.copytree(base, root, symlinks=True,
                            ignore=shutil.ignore_patterns('vendor', '.zig-cache', 'zig-out', '.git'))
            (root / 'vendor').symlink_to(vendor)

            def run(args, **kw):
                return subprocess.run(args, cwd=root, env=env, check=True, **kw)

            run([sys.executable, Path(__file__).resolve(), root])
            run(['zig', 'test', 'kw-v27-codegen-test.zig'])
            run(['zig', 'test', 'kw-v26-opt-test.zig'])
            # The QEMU step depends on the full install step (including jit-emitter).
            with tempfile.TemporaryFile(mode='w+') as log:
                try:
                    run(['zig', 'build', 'test', '-j4', '-Dkwemu-jit=true', '-Dkwemu-jit-threshold=262144',
                         '-Dkwemu-atomics=true', '-Dkwemu-stats=false'], stdout=log, stderr=subprocess.STDOUT)
                finally:
                    log.seek(0)
                    lines = log.readlines()
                    sys.stdout.writelines(lines)
            check_results(flags, lines)

            out = root / 'zig-out'
            harness = root / 'tmp/harness-v26-emitter'
            shutil.copytree(out / 'guest/a64', harness)
            shutil.copyfile(out / 'bin/kwemu-harness-jit.wasm', harness / 'jit.wasm')
            run([*lower, harness / 'jit.wasm', '-o', harness / 'jit32.wasm'])
            run([*lower, out / 'bin/jit-emitter.wasm', '-o', 'jit-emitter.wasm'])
            for name in ('jit-emitter.mjs', 'test-v26-emitter.mjs'):
                shutil.copyfile(here / name, root / name)
            run(['node', '--experimental-wasm-branch-hinting', 'test-v26-emitter.mjs'])


if len(sys.argv) == 3 and sys.argv[1] == '--matrix':
    matrix(Path(sys.argv[2]).resolve())
    sys.exit(0)
if len(sys.argv) != 2:
    sys.exit(f'Usage: {sys.argv[0]} [--matrix] /engine')


def flag(name):
    value = os.environ.get('KW_V27_' + name, '1')
    if value not in ('0', '1'):
        raise ValueError(f'KW_V27_{name} must be 0 or 1')
    return value == '1'


dense, precise, hints = map(flag, switches)
tree = Path(sys.argv[1]).resolve()
emu = tree / 'src/emu'
jit = tree / 'src/a64/jit'
core = (emu / 'jitcore.zig').read_text()
branch = (jit / 'branch.zig').read_text()
generic = (jit / 'generic.zig').read_text()
mem = (jit / 'mem.zig').read_text()


def sub(source, old, new, count=1):
    if source.count(old) != count:
        raise ValueError(f'Expected {count} matches, found {source.count(old)} for {old!r}')
    return source.replace(old, new)


def patch(old, new, count=1):
    global core
    core = sub(core, old, new, count)


# Only the code section needs parsing. No function imports, 4 parameters,
# at most 32 clusters plus f. The v26 emission hooks declare no helpers.
codegen = """// SPDX-License-Identifier: GPL-2.0-only
pub const dense = %s;
pub const precise = %s;
pub const hints = %s;
""" % tuple(str(v).lower() for v in (dense, precise, hints))
codegen += r'''
const Error = error{Unexpected};
const max_funcs = 33;
const max_locals = 192; // common.zig currently needs 161, including parameters
const name = "metadata.code.branch_hint";

/// The JIT emits padded u32 lengths, canonical local operands, and only
/// single-byte block types. Reject unknown encodings before changing any
/// byte, including an unexpected opcode in the very last cluster.
pub const Reader = struct {
    bytes: []const u8,
    pos: usize = 0,
    local: u32 = 0,

    pub fn byte(r: *Reader) Error!u8 {
        if (r.pos >= r.bytes.len) return error.Unexpected;
        defer r.pos += 1;
        return r.bytes[r.pos];
    }

    pub fn take(r: *Reader, n: usize) Error![]const u8 {
        if (n > r.bytes.len - r.pos) return error.Unexpected;
        defer r.pos += n;
        return r.bytes[r.pos..][0..n];
    }

    pub fn uint(r: *Reader) Error!u32 {
        var v: u32 = 0;
        var shift: u5 = 0;
        while (true) : (shift += 7) {
            const b = try r.byte();
            if (shift == 28 and b > 15) return error.Unexpected;
            v |= @as(u32, b & 127) << shift;
            if (b < 128) return v;
        }
    }

    fn leb(r: *Reader, comptime bits: usize, comptime signed: bool) Error!void {
        for (0..(bits + 6) / 7) |i| {
            const b = try r.byte();
            if (b >= 128) continue;
            if (7 * (i + 1) > bits) {
                const limit = 1 << (bits % 7 - @intFromBool(signed));
                if (b >= limit and (!signed or b < 128 - limit)) return error.Unexpected;
            }
            return;
        }
        return error.Unexpected;
    }

    fn memarg(r: *Reader) Error!void {
        if (try r.uint() > 4) return error.Unexpected;
        try r.leb(64, false);
    }

    /// Consume exactly one instruction, including the SIMD prefix ULEB,
    /// memargs, shuffle/const payloads, lane bytes and table default.
    pub fn instruction(r: *Reader) Error!u8 {
        const op = try r.byte();
        switch (op) {
            0x00, 0x01, 0x05, 0x0b, 0x0f, 0x1a, 0x1b, 0x45...0xc4 => {},
            0x02...0x04 => switch (try r.byte()) {
                0x40, 0x7b...0x7f => {},
                else => return error.Unexpected,
            },
            0x0c, 0x0d, 0x10, 0x12, 0x23, 0x24 => _ = try r.uint(),
            0x0e => {
                const n = try r.uint();
                for (0..n) |_| _ = try r.uint();
                _ = try r.uint();
            },
            0x11, 0x13 => {
                _ = try r.uint();
                _ = try r.uint();
            },
            0x1c => {
                if (try r.uint() != 1 or try r.byte() != 0x7b) return error.Unexpected;
            },
            0x20...0x22 => r.local = try r.uint(),
            0x28...0x3e => try r.memarg(),
            0x41 => try r.leb(32, true),
            0x42 => try r.leb(64, true),
            0x43 => _ = try r.take(4),
            0x44 => _ = try r.take(8),
            0xfc => switch (try r.uint()) {
                0...7, 0x15, 0x16 => {}, // saturating conversions, mul_wide
                else => return error.Unexpected,
            },
            0xfd => switch (try r.uint()) {
                0...11, 0x5c, 0x5d => try r.memarg(),
                12, 13 => _ = try r.take(16),
                0x15...0x22 => _ = try r.byte(),
                0x54...0x5b => {
                    try r.memarg();
                    _ = try r.byte();
                },
                14...20, 0x23...0x53, 0x5e...0x99, 0x9b...0xa1, 0xa3, 0xa4,
                0xa7...0xae, 0xb1, 0xb5...0xba, 0xbc...0xc1, 0xc3, 0xc4,
                0xc7...0xce, 0xd1, 0xd5...0xe1, 0xe3...0xed, 0xef...0xff,
                0x105...0x108 => {}, // includes relaxed (n)madd
                else => return error.Unexpected,
            },
            0xfe => switch (try r.uint()) {
                0...2, 0x10...0x4e => try r.memarg(),
                3 => if (try r.byte() != 0) return error.Unexpected,
                else => return error.Unexpected,
            },
            else => return error.Unexpected,
        }
        return op;
    }
};

const Body = struct {
    end: [3]u8 = undefined,
    types: [3]u8 = undefined,
    groups: usize,
    first: usize,
    last: usize,

    fn read(r: *Reader) Error!Body {
        const at = r.pos;
        const len = try r.uint();
        if (r.pos - at != 5 or len > r.bytes.len - r.pos) return error.Unexpected;
        var b: Body = .{ .first = r.pos, .last = r.pos + len, .groups = try r.uint() };
        if (b.groups > 3) return error.Unexpected;
        var total: u32 = 4;
        for (0..b.groups) |i| {
            const n = try r.uint();
            if (n > max_locals - total) return error.Unexpected;
            total += n;
            b.end[i] = @intCast(total);
            b.types[i] = try r.byte();
            if (b.types[i] != ([_]u8{ 0x7e, 0x7b, 0x7f })[i]) return error.Unexpected;
        }
        if (r.pos >= b.last or r.bytes[b.last - 1] != 0x0b) return error.Unexpected;
        return b;
    }
};

const Used = struct {
    bits: [3]u64 = .{ 0, 0, 0 },

    fn bit(i: usize) u64 {
        return @as(u64, 1) << @truncate(i);
    }

    fn scan(u: *Used, r: *Reader, b: Body) Error!usize {
        const limit = if (b.groups == 0) 4 else b.end[b.groups - 1];
        var shrink: usize = 0;
        while (r.pos < b.last) {
            const at = r.pos;
            const op = try r.instruction();
            if (op >= 0x20 and op <= 0x22) {
                if (r.local >= limit) return error.Unexpected;
                shrink += r.pos - at - 2;
                u.bits[r.local / 64] |= bit(r.local);
            }
        }
        if (r.pos != b.last) return error.Unexpected;
        return shrink;
    }

    /// Stable index order within each type. Removing locals can never
    /// increase an index, so the write cursor never passes the read cursor.
    fn declare(u: *const Used, w: *Writer, b: Body, map: *[max_locals]u8) void {
        const groups = w.pos;
        w.byte(0);
        var next: u8 = 4;
        var first: usize = 4;
        for (0..b.groups) |g| {
            const start = next;
            for (first..b.end[g]) |i| {
                if (u.bits[i / 64] & bit(i) == 0) continue;
                map[i] = next;
                next += 1;
            }
            if (next != start) {
                w.buf[groups] += 1;
                w.uint(next - start);
                w.byte(b.types[g]);
            }
            first = b.end[g];
        }
    }
};

const Writer = struct {
    buf: []u8,
    pos: usize,

    fn byte(w: *Writer, b: u8) void {
        w.buf[w.pos] = b;
        w.pos += 1;
    }

    fn uint(w: *Writer, value: usize) void {
        var n = value;
        while (n >= 128) : (n >>= 7) w.byte(@as(u8, @truncate(n)) | 128);
        w.byte(@intCast(n));
    }

    // Same fixed-width length fields as Emit.reserve/patch.
    fn patch(w: *Writer, at: usize) void {
        var n = w.pos - at - 5;
        for (0..5) |i| {
            w.buf[at + i] = @as(u8, @truncate(n & 127)) | (if (i == 4) @as(u8, 0) else 128);
            n >>= 7;
        }
    }
};

fn width(n: usize) usize {
    return if (n < 128) 1 else if (n < 16384) 2 else if (n < 2097152) 3 else 4;
}

/// Optional, bounded emission scratch. Absolute instruction positions are
/// recorded *after* Emit.op's peepholes, then translated during rewriting.
/// A full list simply leaves subsequent branches unannotated.
pub const Hints = struct {
    entries: [if (hints) 256 else 0]u32 = undefined,
    count: usize = 0,

    pub fn add(h: *Hints, at: usize, likely: bool) void {
        if (!hints or h.count == h.entries.len) return;
        h.entries[h.count] = @intCast(at * 2 + @as(usize, @intFromBool(likely)));
        h.count += 1;
    }

    fn insert(h: *const Hints, w: *Writer, code: usize, sync_limit: usize) void {
        if (!hints or h.count == 0) return;
        // Packed as function:8, offset:23, probability:1 (out <= 4 MiB).
        const list = h.entries[0..h.count];
        var len: usize = 1 + name.len + 1;
        var funcs: usize = 0;
        var start: usize = 0;
        for (list, 0..) |v, i| {
            if (i == 0 or v >> 24 != list[i - 1] >> 24) {
                funcs += 1;
                start = i;
                len += 2;
            }
            if (i - start == 127) len += 1;
            len += width((v & 0xffffff) >> 1) + 2;
        }
        const extra = 1 + width(len) + len;
        // Metadata alone must never force the synchronous path to split
        // a region that fits. Make the same decision in the 4 MiB worker.
        const limit = if (w.pos <= sync_limit) @min(sync_limit, w.buf.len) else w.buf.len;
        if (extra > limit - w.pos) return;
        // The kernel object must not acquire a libc memmove import.
        const out: [*]volatile u8 = w.buf.ptr;
        var i = w.pos;
        while (i > code) {
            i -= 1;
            out[i + extra] = w.buf[i];
        }
        const end = w.pos + extra;
        w.pos = code;
        w.byte(0);
        w.uint(len);
        w.byte(name.len);
        for (name) |c| w.byte(c);
        w.uint(funcs);
        i = 0;
        while (i < list.len) {
            const index = list[i] >> 24;
            start = i;
            while (i < list.len and list[i] >> 24 == index) i += 1;
            w.uint(index);
            w.uint(i - start);
            for (list[start..i]) |v| {
                w.uint((v & 0xffffff) >> 1);
                w.byte(1);
                w.byte(@truncate(v & 1));
            }
        }
        w.pos = end;
    }
};

/// Validate the complete original section before the first in-place edit.
/// Both passes use the same decoder over unchanged, still unread suffixes.
pub fn finish(buf: []u8, size: usize, code: usize, h: *Hints, sync_limit: usize) usize {
    if (!dense and !hints) return size;
    var r: Reader = .{ .bytes = buf[0..size], .pos = code };
    if ((r.byte() catch return size) != 10) return size;
    const len = r.uint() catch return size;
    if (r.pos != code + 6 or len != size - r.pos) return size;
    const n = r.uint() catch return size;
    if (n == 0 or n > max_funcs) return size;
    const bodies = r.pos;
    var max_shrink: usize = 0;
    var used: [max_funcs]Used = undefined;
    for (0..n) |i| {
        const b = Body.read(&r) catch return size;
        if (dense) {
            used[i] = .{};
            max_shrink += r.pos - b.first - 1;
            max_shrink += used[i].scan(&r, b) catch return size;
        } else r.pos = b.last;
    }
    if (r.pos != size) return size;
    // The engine splits at raw emit overflow, before this pass can run.
    // Keep an oversized descriptor visibly oversized in the worker too.
    if (size > sync_limit and size - max_shrink <= sync_limit) return size;
    var w: Writer = .{ .buf = buf, .pos = bodies };
    r.pos = bodies;
    var hint: usize = 0;
    for (0..n) |i| {
        const b = Body.read(&r) catch unreachable;
        w.pos += 5;
        const first = w.pos;
        var map: [max_locals]u8 = undefined;
        if (dense) used[i].declare(&w, b, &map) else w.pos = r.pos;
        while (r.pos < b.last) {
            const at = r.pos;
            if (hints and hint < h.count and h.entries[hint] >> 1 == at) {
                h.entries[hint] = @intCast((i << 24) | ((w.pos - first) << 1) | (h.entries[hint] & 1));
                hint += 1;
            }
            if (!dense) {
                const next = if (hint < h.count) @min(b.last, h.entries[hint] >> 1) else b.last;
                r.pos = next;
                w.pos = next;
                continue;
            }
            const op = r.instruction() catch unreachable;
            if (op >= 0x20 and op <= 0x22) {
                w.byte(op);
                w.uint(if (r.local < 4) r.local else map[r.local]);
            } else {
                for (buf[at..r.pos]) |v| w.byte(v);
            }
        }
        if (dense) w.patch(first - 5);
    }
    if (dense) w.patch(code + 1);
    if (hints and hint == h.count) h.insert(&w, code, sync_limit);
    return w.pos;
}
'''

if precise:
    # Preserve the old return-site predicate, including entry zero, followed
    # BL links and both possible PAC return PCs. Compute it once per attempt
    # (install may shorten rg before retrying), independently of cluster order.
    patch('    cur_pos: u32 = 0,', '''    cur_pos: u32 = 0,
    return_sites: u32 = undefined,''')
    patch('            limit.* = u;\n            if (rg) |r| if (cpu.priv.jit.caps',
          '''            limit.* = u;
            if (rg) |r| r.return_sites = I.branch.returnSites(r);
            if (rg) |r| if (cpu.priv.jit.caps''')
    start = branch.index('/// Return true if member `t`')
    end = branch.index('/// Push ret_pc', start)
    # Leaf inlining adds b_far to both the op enum and this predicate.
    # Its upper a bits are independent ObjC/return tags, even on a plain B.
    far_site = ('            .b_far => if ((o.a & 31) == 30) addSite(rg, &sites, link(o)),\n'
                if '.b_far' in branch[start:end] else '')
    branch = branch[:start] + '''fn addSite(rg: *const Region, sites: *u32, pc: u64) void {
    if (rg.memberAt(pc)) |t| sites.* |= @as(u32, 1) << @intCast(t);
}

/// The old isReturnSiteMember predicate, transposed over the unique
/// member PCs. Entry zero is also a possible return target.
pub fn returnSites(rg: *const Region) u32 {
    var sites: u32 = 1;
    for (0..rg.n) |m| {
        const b = rg.block(m);
        for (jit.ops(rg.cpu, b), 0..) |o, k| switch (o.h) {
            .bl, .blr => addSite(rg, &sites, b.end_pc),
            .bl_f => addSite(rg, &sites, link(o)),
''' + far_site + '''            .generic => if (gen.decode(o.aux())) |f| {
                if (f.kind == .pauth_br and f.q) {
                    addSite(rg, &sites, b.pc +% (@as(u64, @intCast(k)) + 1) * 4);
                    addSite(rg, &sites, b.end_pc);
                }
            },
            else => {},
        };
    }
    return sites;
}

/// The tier represents RET and BR X30 with the same op. For arbitrary
/// indirects keep tiny dispatches intact. Above four members try entry
/// and one known continuation (otherwise its nearest sibling). Other PCs
/// take the normal validated chainOut/run exit.
/// Use one stable mask even inside inlined return continuations.
pub fn indirectMask(rg: *const Region, o: Op) u32 {
    if ((o.h == .br and o.b == 30) or (o.h == .generic and
        (o.aux() == 0xd65f0bff or o.aux() == 0xd65f0fff))) return rg.return_sites;
    if (rg.n <= 4) return (@as(u32, 1) << @intCast(rg.n)) - 1;
    const rest = rg.return_sites & ~@as(u32, 1);
    return if (rest != 0) 1 | (rest & (0 -% rest)) else 3;
}

pub fn dispatch(e: *Emit, rg: *Region, o: Op) void {
    var targets_left = indirectMask(rg, o);
    while (targets_left != 0) : (targets_left &= targets_left - 1)
        e.targetIf(rg, @ctz(targets_left));
}

''' + branch[end:]
    start = branch.index('        .br => {', branch.index('pub fn memberTail('))
    end = branch.index('        else => {},', start)
    branch = branch[:start] + '''        .br, .blr => dispatch(e, rg, last),
''' + branch[end:]
    branch = branch.replace('br/blr compare l_npc with every member\'s pc', 'br/blr compare l_npc with selected PCs')
    branch = branch.replace('an indirect one compares with every member', 'see indirectMask')
    start = generic.index('                if (!f.q and f.n == 30) {')
    end = generic.index('                e.statInc(jc.Jx.region_out);', start)
    # Pass the decoded op, *after* PAC, link register and code_done stores.
    generic = generic[:start] + '''                jit.branch.dispatch(e, rg, jit.ops(rg.cpu, at.b)[at.k]);
''' + generic[end:]

    # SCC grouping remains conservative (a switch can still be one cluster).
    # Only actual transfers require checked cluster entries and full prologues.
    patch('''                    if (ed.all) {
                        r |= all_mask;
                        xo |= all_mask;
                    }
                    if (I.indirect(o)) xo |= all_mask;''',
          '''                    if (ed.all) r |= all_mask;
                    if (I.indirect(o)) xo |= I.branch.indirectMask(rg, o);''')
    patch('if (I.indirect(mo) or mo.imm == smb.pc) break :blk_fs false;',
          '''if (I.indirect(mo) and I.branch.indirectMask(rg, mo) & (@as(u32, 1) << @intCast(sm)) != 0)
                            break :blk_fs false;
                        if (mo.imm == smb.pc) break :blk_fs false;''')
    if 'flat_plan: v26.FlatPlan' in core:
        # Keep v26's poll schedule, even on direct edges in mixed regions.
        # A generic PAC branch dispatches in generic.emit; the synthetic
        # trailing goto is dead there. Without PAC support the generic
        # interpreter call may side-exit to pc+4 and the goto remains live.
        patch('''                    if (I.indirect(mo)) {
                        for (0..k) |pi| needs_poll[pi] = true;
                        if (!e.v2) rg.flat_plan.indirect(m);
                        break;
                    }''',
              '''                    if (I.indirect(mo)) {
                        for (0..k) |pi| needs_poll[pi] = true;
                        if (!e.v2) {
                            var mask = I.branch.indirectMask(rg, mo);
                            while (mask != 0) : (mask &= mask - 1) rg.flat_plan.edge(m, @ctz(mask));
                        }
                        if (mo.h != .generic or I.branch.authEnabled(e, mo)) break;
                    }''')
        # Back edges still need dispatch. Its even-numbered labels for
        # members without a checked predecessor are never selected.
        patch('                checkedEntry(e, rg, m, needs_poll[pi]);',
              '''                if (e.v2 or rg.flat_plan.incoming & v26.FlatPlan.bit(m) != 0)
                    checkedEntry(e, rg, m, needs_poll[pi]);''')
        branch = sub(branch, 'pub fn dispatch(e: *Emit, rg: *Region, o: Op) void {',
                     '''pub fn authEnabled(e: *Emit, o: Op) bool {
    if (o.h != .generic) return false;
    const f = gen.decode(o.aux()) orelse return false;
    return f.kind == .pauth_br and gen.enabled(e, f);
}

pub fn dispatch(e: *Emit, rg: *Region, o: Op) void {''')
        patch('''                I.emitOp(e, all[k], k, pc, b, self_loop);
                pc = I.nextPc(all[k], pc);''',
              '''                I.emitOp(e, all[k], k, pc, b, self_loop);
                // PAC already dispatched or exited. Do not generate the
                // tier's synthetic goto to an unplanned checked label.
                if (I.branch.authEnabled(e, all[k])) return;
                pc = I.nextPc(all[k], pc);''')

if dense or hints:
    patch('pub const v26 = @import("kwv26.zig");',
          '''pub const v26 = @import("kwv26.zig");
const v27 = @import("kwv27.zig");''')
    patch('            top: u32 = 0,',
          '''            top: u32 = 0,
            hints: v27.Hints = .{},''')
    patch('''            e.patch(code_sec);
            if (!e.ok) return error.Overflow;
            return e.pos;''',
          '''            e.patch(code_sec);
            if (!e.ok) return error.Overflow;
            return v27.finish(e.buf, e.pos, code_sec - 1, &e.hints, buf_size);''', 2)

if hints:
    patch('            pub fn open(e: *Emit, kind: u8, bt: u8) void {',
          '''            pub noinline fn hintIf(e: *Emit, bt: u8, likely: bool) void {
                e.open(W.@"if", bt);
                if (e.ok) e.hints.add(e.pos - 2, likely);
            }
            pub noinline fn hintBr(e: *Emit, likely: bool) void {
                e.op(W.br_if);
                if (e.ok) e.hints.add(e.pos - 1, likely);
            }
            pub fn open(e: *Emit, kind: u8, bt: u8) void {''')

    # Match the actual taken condition at the emission site. Never infer
    # probabilities from instruction bytes or the constants inside them.
    plain = 'e.open(W.@"if", W.void_t);'
    cold = 'e.hintIf(W.void_t, false);'
    hot = 'e.hintIf(W.void_t, true);'

    def annotate(source, context, likely, count=1):
        assert context.count(plain) == 1
        return sub(source, context, context.replace(plain, hot if likely else cold), count)

    for spaces, count in [(12, 1), (16, 2)]:
        indent = '\n' + ' ' * spaces
        core = annotate(core, indent.join(['e.get(l_cpu);', 'e.op(W.i64_eqz);', plain]), False, count)
    core = annotate(core, plain + '\n                e.handBack(k, pc);', False)
    core = annotate(core, plain + '''
                e.get(I.l_e);
                e.addr();
                e.mem(W.i64_load, 3, tlb_off + 8);''', True)
    mem = sub(mem, '''    e.open(W.@"if", W.i64_t);
    e.get(cm.l_va);
    e.get(la);''', '''    e.hintIf(W.i64_t, true);
    e.get(cm.l_va);
    e.get(la);''')
    for stat in ('region_stop', 'region_stale'):
        core = annotate(core, plain + f'\n            e.statInc(Jx.{stat});', False)
    # All the standalone and region stop guards include a budget or IRQ
    # test. Do not annotate the periodic poll counter's 1-in-4 condition.
    for spaces in (20, 24):
        indent = '\n' + ' ' * spaces
        action = 'e.exit(b.pc, code_done_stop);' if spaces == 20 else 'e.statInc(Jx.region_stop);'
        core = annotate(core, plain + indent + action, False, 3)
    core = annotate(core, '''e.get(I.l_npc);
                e.op(W.i64_eq);
                ''' + plain, True, 2)
    patch('e.op(W.br_if);\n                e.uleb(1); // ic_hit',
          'e.hintBr(true);\n                e.uleb(1); // ic_hit', 2)
    patch('e.op(W.br_if);\n                e.uleb(0); // ic_miss',
          'e.hintBr(false);\n                e.uleb(0); // ic_miss')
    patch('I.poll(e);\n                e.op(W.br_if);', 'I.poll(e);\n                e.hintBr(false);', 2)
    for context in (
        plain + '\n    // Conversions of the proven inputs',
        plain + '\n        e.get(lq);\n        cm.setV(e, f.d);',
        'else fastIxc(e, t7);\n    e.op(W.i32_and);\n    guardFz(e, f, dbl, ln, lm);\n    ' + plain,
        plain + '\n    e.get(lq);\n    k128Gen(e,',
        'fzOk(e, &.{ln}, f.h == 1, null, .locals);\n    ' + plain,
        plain + '\n    if (f.rnd == 6) { // FRINTX:',
    ):
        generic = annotate(generic, context, True)

tests = 'kw-v27-codegen-test.zig'
test_source = (here / tests).read_text()
(emu / 'kwv27.zig').write_text(codegen)
(emu / 'jitcore.zig').write_text(core)
(jit / 'branch.zig').write_text(branch)
(jit / 'generic.zig').write_text(generic)
(jit / 'mem.zig').write_text(mem)
(tree / tests).write_text(test_source)
(jit / tests).write_text(test_source.replace('src/emu/kwv27.zig', '../../emu/kwv27.zig'))
with (jit / 'tests.zig').open('a') as f:
    f.write('''
comptime {
    const codegen = @import("kw-v27-codegen-test.zig");
    if (jc.enabled) _ = codegen.Integration(mach, tier, jc, @import("emit.zig"));
}
''')

# kw-v26-emitter.py hashes the unstamped sources. Repeat that exact operation
# when we follow it, so incompatible descriptors can never share the stamp.
emitter = tree / 'src/jit-emitter.zig'
if emitter.exists():
    source, count = re.subn(r'const src_stamp: u32 = 0x[0-9a-f]{8};',
                            'const src_stamp: u32 = 0;', emitter.read_text())
    if count != 1:
        raise ValueError('Check kw-v26-emitter.py stamp')
    digest = hashlib.sha256()
    for path in [tree / 'build.zig', *sorted((tree / 'src').rglob('*.zig'))]:
        data = source.encode() if path == emitter else path.read_bytes()
        digest.update(path.relative_to(tree).as_posix().encode() + b'\0' + data + b'\0')
    stamp = digest.hexdigest()[:8]
    emitter.write_text(sub(source, 'const src_stamp: u32 = 0;', f'const src_stamp: u32 = 0x{stamp};'))
print(f'Applied kw-v27-codegen to {tree} ({dense=}, {precise=}, {hints=})')
