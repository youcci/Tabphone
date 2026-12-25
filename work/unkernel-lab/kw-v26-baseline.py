# SPDX-License-Identifier: GPL-2.0-or-later
"""Tabphone v26 decoded A64 superops. Run in the unkernel build directory.

    KW_V26_SUPEROPS=0 python3 kw-v26-baseline.py /off
    python3 kw-v26-baseline.py /on
    python3 kw-v26-baseline.py --bench /off /on
    python3 kw-v26-baseline.py --size /off.vmlinux /on.vmlinux
    python3 kw-v26-baseline.py --size /off.wasm /on.wasm

The benchmark uses Zig 0.16, Node 24, and the project's wasm-opt (or
WASM_OPT). Give --size matched, named SMP kernels before or after lowering.

An absent target is built with kw-v25-opt.py. An existing v25 (or v26 JIT)
tree is patched in place. KW_V26_SUPEROPS=0 leaves the baseline byte-for-byte
unchanged. Only the decoder and interpreter change. Keep the second Op intact
for JIT handbacks, validation, fault PCs, and the block's instruction count.
"""
from pathlib import Path
import os
import subprocess
import sys


# These tags are local to the interpreter. In particular g on loads must stay
# 0 or 1 for jit/mem.zig. Never repurpose the generic op's raw instruction.
TAGS = """
/// A tag describes the edge to the next slot, not a new H. Even a tagged
/// slot can be entered directly (e.g. after a compiled memory miss).
pub inline fn tagNext(p: *Op, d: Decoded) void {
    const h = d.h();
    switch (p.h) {
        .adds_i, .adds_rr, .addsubs_r, .ands_i, .ands_r => {
            if (h == .bcond_x or h == .bcond) p.g |= 128;
        },
        .movi, .add_i => {
            // g names the successor, c forwards its data slot (including
            // XZR stores). A false dependency on SP vs XZR is impossible:
            // the decoder has already mapped them to different slots.
            if (h == .ldr64_i or h == .ldr32_i or h == .str64_i or h == .str32_i) {
                if (d.op().b != p.a) return;
                p.c = d.op().a;
            } else if (h == .add_i) {
                if (p.h != .movi or d.op().d != 0 or d.op().a != p.a or d.op().b != p.a) return;
            } else if (h == .cbz or h == .cbz_x) {
                if (d.op().a != p.a) return;
            } else if (h != .br) return;
            p.g = @intFromEnum(h);
        },
        .mov => switch (h) {
            .mov, .bl, .bl_f, .blr, .br => p.g = @intFromEnum(h),
            else => {},
        },
        .ldr32_i => {
            if ((h == .cbz or h == .cbz_x) and d.op().a == p.a) p.f = 1;
        },
        .ldr64_i, .str64_i, .stp64, .ldp64 => {
            if (p.h == .ldr64_i and (h == .cbz or h == .cbz_x) and d.op().a == p.a) {
                p.f = 1;
                return;
            }
            if (h != p.h or d.op().b != p.b) return;
            if ((h == .ldp64 and p.c == p.b) or
                ((h == .ldp64 or h == .ldr64_i) and p.a == p.b)) return;
            // Stack saves ascend. Restores often descend. The high bit of
            // f means a contiguous pair, with the second data slot below.
            const two = h == .stp64 or h == .ldp64;
            const size: u64 = if (two) 16 else 8;
            if (d.imm != p.imm +% size and !(two and d.imm == p.imm -% size)) return;
            p.f = d.op().a | 128;
            if (two) p.g = d.op().c | (if (d.imm == p.imm -% size) @as(u8, 128) else 0);
        },
        else => {},
    }
}
"""

HELPERS = """
inline fn countOp(cpu: *Cpu, h: H) void {
    if (kwemu.stats_on) {
        cpu.priv.stats.op_hist[@intFromEnum(h)] += 1;
        const g = &cpu.priv.stats.jit.hb_gen;
        if (h != .goto) g[@intCast(g[tier.Ax.cur])] += 1;
    }
}

/// Keep uncommon indexed vector, writeback and multiply/divide forms
/// out of runOps. Leave byte accesses and bulk Q copies in the hot loop.
fn cold(comptime h: H) bool {
    return switch (h) {
        .ldp_q_w, .stp_q_w, .ldr_q_w, .ldr_q_r, .str_q_w, .str_q_r,
        .ldp32_w, .stp32_w, .ldr16_w, .str16_w, .ldr16_r, .str16_r,
        .maddl, .umulh, .smulh, .udiv, .sdiv, .rorv, .adc,
        => true,
        else => false,
    };
}

noinline fn coldOp(w: u64, o: [*]const Op, x: [*]u64, cpu: *Cpu) Next {
    return switch (o[0].h) {
        inline else => |h| if (comptime cold(h)) doOp(h, w, o, x, cpu, 0) else unreachable,
    };
}

/// Two same-page contiguous transfers may share the existing fast lookup.
/// On any miss (including a page split or a code mark), execute just the
/// first Op normally. The second then has its own PC, fault and stop path.
inline fn memoryPair(comptime h: H, w: u64, o: [*]const Op, x: [*]u64, cpu: *Cpu) bool {
    const load = h == .ldp64 or h == .ldr64_i;
    const two = h == .ldp64 or h == .stp64;
    const span = if (two) 32 else 16;
    const back = if (two) (w >> 63) << 4 else 0;
    const va = (slot(x, w, 2).* +% o[0].imm) -% back;
    const host = (if (load) cpu.readFast(va, span) else cpu.writeFast(va, span)) orelse return false;
    const first = host + back;
    const second = host + (span / 2 - back);
    const a = slot(x, w, 1);
    const b = slot(x, w, 3);
    const d = &x[fld(w, 6) & 127];
    const e = &x[fld(w, 7) & 127];
    if (load) {
        a.* = Cpu.hostRead(u64, first);
        if (two) b.* = Cpu.hostRead(u64, first + 8);
        d.* = Cpu.hostRead(u64, second);
        if (two) e.* = Cpu.hostRead(u64, second + 8);
    } else {
        Cpu.hostWrite(u64, first, a.*);
        if (two) Cpu.hostWrite(u64, first + 8, b.*);
        Cpu.hostWrite(u64, second, d.*);
        if (two) Cpu.hostWrite(u64, second + 8, e.*);
    }
    return true;
}

inline fn valueBranch(v: u64, o: [*]const Op, x: [*]u64, end_pc: u64) Next {
    const w = word(o);
    const taken = ((v & (ones >> sh(w, 5))) == 0) != (fld(w, 4) != 0);
    if (o[0].h == .cbz) {
        x[ops.zr] = if (taken) o[0].imm else end_pc;
        return .done;
    }
    if (!taken) return .cont;
    x[ops.zr] = o[0].imm;
    return .side;
}

"""

DISPATCH = """                countOp(cpu, h);
                if (comptime cold(h)) break :blk coldOp(w, o, x, cpu);
                switch (h) {
                    .adds_i, .adds_rr, .addsubs_r, .ands_i, .ands_r => {
                        // Always materialize all four flags, including on a
                        // taken exit. Bits 4..7 of g are unused by these ops.
                        _ = doOp(h, w, o, x, cpu, end_pc);
                        if (w >> 63 == 0) break :blk .cont;
                        o += 1;
                        countOp(cpu, o[0].h);
                        if (o[0].h == .bcond) break :blk doOp(.bcond, word(o), o, x, cpu, end_pc);
                        break :blk doOp(.bcond_x, word(o), o, x, cpu, end_pc);
                    },
                    .movi, .add_i => {
                        const v = if (h == .movi) o[0].imm else
                            (slot(x, w, 2).* +% o[0].imm) & (ones >> sh(w, 4));
                        slot(x, w, 1).* = v;
                        if (fld(w, 7) == 0) break :blk .cont;
                        // Commit the prefix before a possible fault. In
                        // particular, Rt can alias the address register.
                        o += 1;
                        countOp(cpu, o[0].h);
                        const data = slot(x, w, 3);
                        const va = v +% o[0].imm;
                        if (fld(w, 7) == @intFromEnum(H.ldr64_i)) {
                            data.* = ld(u64, cpu, va) orelse break :blk .fault;
                            break :blk .cont;
                        }
                        switch (@as(H, @enumFromInt(fld(w, 7)))) {
                            .ldr32_i => data.* = ext(ld(u32, cpu, va) orelse break :blk .fault, word(o)),
                            .str64_i => break :blk stored(st(u64, cpu, va, data.*)),
                            .str32_i => break :blk stored(st(u32, cpu, va, @truncate(data.*))),
                            .add_i => slot(x, w, 1).* = va,
                            .cbz, .cbz_x => break :blk valueBranch(v, o, x, end_pc),
                            .br => break :blk doOp(.br, word(o), o, x, cpu, end_pc),
                            else => unreachable,
                        }
                        break :blk .cont;
                    },
                    .mov => {
                        _ = doOp(h, w, o, x, cpu, end_pc);
                        if (fld(w, 7) == 0) break :blk .cont;
                        o += 1;
                        countOp(cpu, o[0].h);
                        break :blk switch (@as(H, @enumFromInt(fld(w, 7)))) {
                            inline .mov, .bl, .bl_f, .blr, .br => |k| doOp(k, word(o), o, x, cpu, end_pc),
                            else => unreachable,
                        };
                    },
                    .ldr64_i, .ldr32_i, .str64_i, .ldp64, .stp64 => {
                        if (h != .ldr32_i and fld(w, 6) >= 128 and memoryPair(h, w, o, x, cpu)) {
                            o += 1;
                            countOp(cpu, h);
                            break :blk .cont;
                        }
                        const result = doOp(h, w, o, x, cpu, end_pc);
                        if (h == .ldr32_i or h == .ldr64_i) {
                            if (result == .cont and fld(w, 6) == 1) {
                                o += 1;
                                countOp(cpu, o[0].h);
                                break :blk valueBranch(slot(x, w, 1).*, o, x, end_pc);
                            }
                        }
                        break :blk result;
                    },
                    else => break :blk doOp(h, w, o, x, cpu, end_pc),
                }
"""


def splice(src, start, end, replacement):
    if src.count(start) != 1 or src.count(end) != 1:
        raise ValueError(f'Unexpected v25 source around {start!r} .. {end!r}')
    i = src.index(start)
    return src[:i] + replacement + src[src.index(end, i):]


def patch(target):
    here = Path(__file__).resolve().parent
    if not target.exists():
        subprocess.run([sys.executable, str(here / 'kw-v25-opt.py'), str(target)], check=True)
    if os.environ.get('KW_V26_SUPEROPS', '1') != '1':
        print(f'KW_V26_SUPEROPS off, kept {target} unchanged')
        return
    a64 = target / 'src/a64'
    tier = splice((a64 / 'tier.zig').read_text(),
                  '            // Bit 7 of g is unused on these three op kinds.',
                  '            // Two 8-byte stores',
                  '            if (n != 0) ops.tagNext(&o[n - 1], d);\n')
    execute = splice((a64 / 'opexec.zig').read_text(),
                     '                if (kwemu.stats_on) {\n                    cpu.priv.stats.op_hist[@intFromEnum(h)]',
                     '            },\n        };\n        if (r != .cont)', DISPATCH)
    anchor = '/// Run the ops from `o0`'
    if execute.count(anchor) != 1:
        raise ValueError('Missing runOps')
    execute = execute.replace(anchor, HELPERS + anchor)
    # Commit NZCV last, so the immediate B.cond can use the local result
    # without a reload through a potentially aliasing register store.
    for flags, result, count in [
        ('r.f', '(r.r >> cw) & all(fld(w, 6))', 1),
        ('r.f', '(r.r >> cw) & all((g >> 1) & 1)', 2),
        ('logicFlags(r << sh(w, 4))', 'r & all(fld(w, 6))', 1),
        ('logicFlags(r)', '(r >> cw) & all((g >> 1) & 1)', 1),
    ]:
        a = f'            nzcvPtr(x).* = {flags};'
        b = f'            slot(x, w, 1).* = {result};'
        if execute.count(a + '\n' + b) != count:
            raise ValueError(f'Unexpected v25 flag writer for {result}')
        execute = execute.replace(a + '\n' + b, b + '\n' + a)
    tests = here / 'kw-v26-baseline-test.zig'
    if tests.exists():
        test_code, _ = tests.read_text().split('// Standalone benchmark')
        tier += '\n' + test_code
    (a64 / 'ops.zig').write_text((a64 / 'ops.zig').read_text() + TAGS)
    (a64 / 'tier.zig').write_text(tier)
    (a64 / 'opexec.zig').write_text(execute)
    print(f'Applied kw-v26-baseline to {target}')


# Benchmark-only exports and dispatch counters never enter the kernel. Count
# in a second build so that instrumentation cannot perturb the timed loop.
BENCH_JS = r"""
const assert = require('node:assert/strict');
const read = require('node:fs').readFileSync;
function load(path) {
    return new WebAssembly.Instance(new WebAssembly.Module(read(path))).exports;
}
const roots = process.argv.slice(1);
const timed = roots.map(p => load(p + '/bench.wasm'));
const counted = roots.map(p => load(p + '/meter.wasm'));
const median = a => a.sort((x, y) => x - y)[a.length >> 1];
const reps = 500000;
for (const [which, name] of ['synthetic', '-[Hello viewDidLoad]'].entries()) {
    const n = timed[0].setup(which);
    assert.equal(timed[1].setup(which), n);
    const ops = counted.map(m => {
        assert.equal(m.setup(which), n);
        m.batch(2); // warm both TLBs
        const before = m.dispatches();
        m.batch(1);
        return m.dispatches() - before;
    });
    const samples = [[], []];
    for (let i = 0; i < 25; ++i) {
        const sums = [];
        for (const k of [i & 1, 1 - (i & 1)]) {
            const start = process.hrtime.bigint();
            sums[k] = timed[k].batch(reps);
            const ns = Number(process.hrtime.bigint() - start);
            if (i >= 4) samples[k].push(ns / (reps * n));
        }
        assert.equal(sums[0], sums[1]);
    }
    const [a, b] = samples.map(median);
    console.log(name, n, 'guest insns, dispatches', ops.join(' -> '),
        '(' + (100 - 100 * ops[1] / ops[0]).toFixed(1) + '% fewer),',
        a.toFixed(3), '->', b.toFixed(3), 'ns/insn,', (a / b).toFixed(3) + 'x');
}
"""


def benchmark(off, on):
    import shutil
    import tempfile

    source = Path(__file__).with_name('kw-v26-baseline-test.zig').read_text()
    bench = source[source.index('// Standalone benchmark'):]
    opts = """pub const jit = false;
pub const jit_threshold: u32 = 262144;
pub const jit_grow: u32 = 32768;
pub const jit_chain_grow_shift: u32 = 0;
pub const a64_ref = false;
pub const stats = false;
"""
    with tempfile.TemporaryDirectory() as temp:
        dirs = []
        for label, root in [('off', off), ('on', on)]:
            work = Path(temp) / label
            dirs.append(work)
            shutil.copytree(root / 'src', work)
            (work / 'bench.zig').write_text(bench)
            (work / 'options.zig').write_text(opts)
            target = ['-O', 'ReleaseFast', '-target', 'wasm64-freestanding',
                      '-mcpu=mvp+bulk_memory+sign_ext+nontrapping_fptoint+mutable_globals+simd128+atomics']
            with (work / 'header.zig').open('wb') as header:
                subprocess.run(['zig', 'translate-c', *target, root / 'include/kw_emu.h'],
                               stdout=header, check=True)
            build = ['zig', 'build-exe', *target, '-fstrip', '-fsingle-threaded', '-fno-stack-protector',
                     '-fno-entry', '-rdynamic', '--dep', 'kw_h', '--dep', 'kwemu_options',
                     '-Mroot=bench.zig', '-Mkw_h=header.zig', '-Mkwemu_options=options.zig']
            subprocess.run([*build, '-femit-bin=raw.wasm'], cwd=work, check=True)
            opt = os.getenv('WASM_OPT', root / 'vendor/toolchain/binaryen/bin/wasm-opt')
            subprocess.run([opt, 'raw.wasm', '--enable-threads', '--enable-memory64',
                            '--enable-bulk-memory', '--enable-nontrapping-float-to-int',
                            '--enable-mutable-globals', '--enable-sign-ext', '--enable-simd',
                            '--memory64-lowering', '--table64-lowering', '-O2', '-o', 'bench.wasm'],
                           cwd=work, check=True)
            p = work / 'a64/opexec.zig'
            anchor = '        const r: Next = switch (@as(H,'
            s = p.read_text()
            if s.count(anchor) != 1:
                raise ValueError(f'Cannot instrument {p}')
            p.write_text(s.replace(anchor, '        cases +%= 1;\n' + anchor) +
                         '\nvar cases: u32 = 0;\nexport fn dispatches() u32 { return cases; }\n')
            subprocess.run([*build, '-femit-bin=meter.wasm'], cwd=work, check=True)
        subprocess.run(['node', '-e', BENCH_JS, *dirs], check=True)


# The production Binaryen pass folds runOps into user_mode_loop. Check the
# named wasm64 body before lowering and the whole caller after lowering.
SIZE_JS = r"""
const assert = require('node:assert/strict');
function reader(buf) {
    let pos = 0;
    function uleb() {
        let v = 0, scale = 1, b;
        do {
            b = buf.readUInt8(pos++);
            v += (b & 127) * scale;
            scale *= 128;
        } while (b & 128);
        return v;
    }
    function bytes(n = uleb()) {
        const start = pos;
        pos += n;
        return buf.subarray(start, pos);
    }
    return {uleb, bytes, more: () => pos < buf.length};
}
function section(r, id) {
    while (r.more()) {
        const tag = r.uleb(), data = r.bytes();
        if (tag === id) return reader(data);
    }
    throw Error('missing section ' + id);
}
function details(path) {
    const buf = require('node:fs').readFileSync(path);
    const mod = new WebAssembly.Module(buf);
    const imports = WebAssembly.Module.imports(mod), exports = WebAssembly.Module.exports(mod);
    const n = imports.filter(x => x.kind === 'function').length;
    const code = section(reader(buf.subarray(8)), 10);
    const sizes = Array.from({length: code.uleb()}, () => code.bytes().length);
    const names = section(reader(Buffer.from(WebAssembly.Module.customSections(mod, 'name')[0])), 1);
    const bodies = {};
    for (let i = names.uleb(); i; --i) {
        const index = names.uleb(), name = names.bytes().toString();
        if (name.endsWith('a64.opexec.runOps')) bodies.runOps = sizes[index - n];
        if (name === 'user_mode_loop') bodies.user_mode_loop = sizes[index - n];
    }
    console.log(path, buf.length, 'bytes,', imports.length, 'imports,', exports.length, 'exports,', bodies);
    return {imports, exports, bodies};
}
const [a, b] = process.argv.slice(1).map(details);
assert.deepEqual(a.imports, b.imports);
assert.deepEqual(a.exports, b.exports);
assert.equal(b.imports.length, 80);
assert.equal(b.exports.length, 20);
const key = a.bodies.runOps ? 'runOps' : 'user_mode_loop';
assert.ok(b.bodies[key] <= a.bodies[key], key + ' grew or is missing');
"""


if __name__ == '__main__':
    args = sys.argv[1:]
    if len(args) == 1 and not args[0].startswith('-'):
        patch(Path(args[0]).resolve())
    elif len(args) == 3 and args[0] == '--bench':
        benchmark(Path(args[1]).resolve(), Path(args[2]).resolve())
    elif len(args) == 3 and args[0] == '--size':
        subprocess.run(['node', '-e', SIZE_JS, *args[1:]], check=True)
    else:
        sys.exit('usage: kw-v26-baseline.py TARGET | --bench OFF ON | --size OFF.wasm ON.wasm')
