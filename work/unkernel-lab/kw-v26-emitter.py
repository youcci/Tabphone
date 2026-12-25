# SPDX-License-Identifier: GPL-2.0-only
"""Off-vCPU region emission for kwemu (LAB_OFFVCPU_EMIT=1).

  python3 kw-v26-emitter.py <kwemu tree>   after the last kw-*-opt.py

Adds src/jit-emitter.zig to the tree and to build.zig (bin/jit-emitter.wasm),
and makes the engine able to send regions instead of modules. No new imports
or exports; without cap_emit the engine behaves as before.

Protocol (the three kw_host_jit_* imports are unchanged):
  kw_host_jit_caps()     bit 11 (2048): the host takes region descriptors
  kw_host_jit_compile(ptr, len, slot, flags)
     flags bit 2 (4)     ptr/len is a descriptor (src/jit-emitter.zig), not a
                         module. The other bits keep their meaning.
     result >= 0         taken: the host installs emit(descriptor) in `slot`,
                         now or later, like any asynchronous compile.
     result < 0          not taken: the vCPU emits the module itself and calls
                         again without bit 2. Nothing else changed, so the
                         host may decide this region by region.
"""
from pathlib import Path
import hashlib
import re
import sys

tree = Path(sys.argv[1]).resolve()
here = Path(__file__).resolve().parent


def edit(rel, replacements):
    p = tree / rel
    s = p.read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {rel} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    p.write_text(s)


# kw-v26-opt.py wraps both calls: `offload` makes them as `install` does.
core = (tree / 'src/emu/jitcore.zig').read_text()
alloc, = re.findall(r'const slot_i = (.*);', core)
submit, = re.findall(r'const r = (.*)\(&st\.buf, len, tableSlot\(i\), cflags\);', core)

edit('src/emu/jitcore.zig', [
    ('''const Block = kwemu.Block;

pub const enabled''',
     '''const Block = kwemu.Block;
const emitter = @import("../jit-emitter.zig");

pub const enabled'''),
    ('''pub const cap_wide_mul: u32 = 1024;
''',
     '''pub const cap_wide_mul: u32 = 1024;
/// The host also takes a region instead of its module (compile_region).
pub const cap_emit: u32 = 2048;
'''),
    ('''const compile_keep_live: u32 = 2;
''',
     '''const compile_keep_live: u32 = 2;
/// kw_host_jit_compile flags bit 2: the bytes describe the region
/// (jit-emitter.zig) and the host emits the module itself, or returns a
/// negative result to get the module instead.
const compile_region: u32 = 4;
/// Where modules are emitted: the vCPU's `buf`, or the emitter's `out`.
const out_size = if (emitter.is_root) emitter.out.len else buf_size;
'''),
    ('''            buf: *[buf_size]u8,
            pos: usize = 0,''',
     '''            buf: *[out_size]u8,
            pos: usize = 0,'''),
    ('''                    .buf = &st.buf,
''',
     '''                    .buf = if (emitter.is_root) &emitter.out else &st.buf,
'''),
    ('''                if (e.pos < buf_size) {
''',
     '''                if (e.pos < out_size) {
'''),
    ('''            pub fn cpu(e: *const Emit) *Cpu {
''',
     '''            pub fn cpu(e: *const Emit) *Cpu {
                if (emitter.is_root) return &emitter.cpu;
'''),
    ('''            pub fn callTable(e: *Emit, f: u64) void {
                std.debug.assert(e.table);
''',
     '''            pub fn callTable(e: *Emit, here: u64) void {
                std.debug.assert(e.table);
                const f = if (emitter.is_root) emitter.callIndex(here) else here;
'''),
    ('''        fn install(cpu: *Cpu, rg: *Region, page: u64, grow: ?u32) void {
''',
     '''        const Offload = struct { slot: usize, len: usize, r: i32 };

        /// Offer the host the region itself, so that it is emitted off this CPU.
        /// null: the host wants the module, and the caller goes on as if it had
        /// not been asked (`hand` makes `allocSlot` find the same entry again).
        fn offload(cpu: *Cpu, rg: *Region, grow: ?u32, keep_live: bool) ?Offload {
            const st = &cpu.priv.jit;
            const b = rg.block(0);
            if (st.caps & cap_emit == 0 or !I.supported(I.ops(cpu, b)[0])) return null;
            const closed = rg.n >= @min(st.region_max, max_members) or (rg.n == 1 and selfLoop(cpu, b));
            const n = emitter.write(rg, closed, &st.buf);
            const i = if (keep_live) grow.? else ALLOC;
            const flags = compile_warm | compile_region | if (keep_live) compile_keep_live else 0;
            const r = SUBMIT(&st.buf, n, tableSlot(i), flags);
            if (r < 0) {
                if (!keep_live) st.hand = @intCast(i);
                return null;
            }
            if (grow) |g| {
                if (!keep_live and st.owner[g] != 0) freeSlot(cpu, g, .exit_grow);
                st.exit_grows += 1;
            }
            // The module's size only paces region growth (`noteHot`, `chainOut`).
            // A guess: with SIMD, within a factor of 2 for over 90% of regions.
            return .{ .slot = i, .len = @min(buf_size, 5 * n), .r = r };
        }

        fn install(cpu: *Cpu, rg: *Region, page: u64, grow: ?u32) void {
'''.replace('ALLOC', alloc).replace('SUBMIT', submit)),
    ('''            const len = while (true) {
''',
     '''            const sent = offload(cpu, rg, grow, keep_live);
            const len = if (sent) |s| s.len else while (true) {
'''),
    ('''            const i: usize = if (keep_live) blk: {
''',
     '''            const i: usize = if (sent) |s| s.slot else if (keep_live) blk: {
'''),
    (f'const r = {submit}(&st.buf, len, tableSlot(i), cflags);',
     f'const r = if (sent) |s| s.r else {submit}(&st.buf, len, tableSlot(i), cflags);'),
])

edit('build.zig', [
    ('''    b.installArtifact(harness_jit); // zig-out/bin/kwemu-harness-jit.wasm
''',
     '''    b.installArtifact(harness_jit); // zig-out/bin/kwemu-harness-jit.wasm
    // The region emitter for a host worker, from the engine's own sources.
    const emitter = b.addExecutable(.{
        .name = "jit-emitter",
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/jit-emitter.zig"),
            .target = wasm64,
            .optimize = lib_optimize,
            .single_threaded = true,
            .stack_protector = false,
            .strip = lib_optimize != .Debug,
            .imports = &.{ .{ .name = "kw_h", .module = kw_h_wasm }, .{ .name = "kwemu_options", .module = kw_opts_jit_mod } },
        }),
    });
    emitter.entry = .disabled;
    emitter.rdynamic = true;
    b.installArtifact(emitter); // zig-out/bin/jit-emitter.wasm
'''),
])

# The stamp makes the emitter refuse descriptors of any other source tree.
target = tree / 'src/jit-emitter.zig'
target.write_text((here / 'jit-emitter.zig').read_text())
digest = hashlib.sha256()
for path in [tree / 'build.zig', *sorted((tree / 'src').rglob('*.zig'))]:
    digest.update(path.relative_to(tree).as_posix().encode() + b'\0' + path.read_bytes() + b'\0')
edit('src/jit-emitter.zig', [
    ('const src_stamp: u32 = 0;\n', f'const src_stamp: u32 = 0x{digest.hexdigest()[:8]};\n'),
])
print(f'Applied kw-v26-emitter to {tree} (stamp 0x{digest.hexdigest()[:8]})')
