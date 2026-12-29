# SPDX-License-Identifier: GPL-2.0-only
"""Tabphone v29 memory path: the data-TLB checks of compiled loads and stores.

  KW_V29_...=0|1 python3 kw-v29-mem.py <kwemu tree>

Run from a directory with the lab patches, on a tree patched by kw-v26-opt.py,
kw-v26-baseline.py and the three kw-v27-*.py, before kw-v26-emitter.py, whose
stamp covers every source file. With all flags 0 the tree is not touched.

KW_V29_MEM32_I32=1     on a memory32 kernel the TLB entry's address and the host
    address are i32 sums of wrapped operands, not wrapped i64 sums. Code for a
    memory64 kernel does the same as before.
KW_V29_TLB_REFILL=1    a compiled load that misses the read TLB calls
    Cpu.jitReadFill, which walks the page table, and runs on. A V load across a
    page end runs on from a copy of its bytes. Whatever the helper refuses (a
    fault, an integer load or several accesses across a page end) is handed
    back as before. Stores that miss are always handed back.
KW_V29_TLB_COALESCE=1  loads and stores of one base register share one check (a
    write check if there is a store: a writable page is readable), also on both
    sides of the base. A block whose shared checks keep crossing a page end is
    compiled again with a check per access.

The helper is called through env.table by an index that compiled code loads
from struct kw_cpu, and the request for single checks travels in the caps, so
jit-emitter.wasm emits the same bytes as the vCPU without a change to it.
struct kw_cpu keeps its size (KW_CPU_SIZE), and imports and exports stay.
"""
import os
from pathlib import Path
import sys


def flag(name):
    value = os.environ.get('KW_V29_' + name, '1')
    if value not in ('0', '1'):
        raise ValueError(f'KW_V29_{name} must be 0 or 1')
    return value == '1'


flags = {'mem32': flag('MEM32_I32'), 'refill': flag('TLB_REFILL'), 'coalesce': flag('TLB_COALESCE')}
tree = Path(sys.argv[1]).resolve()
here = Path(__file__).resolve().parent
summary = f'({", ".join(f"{k}={int(v)}" for k, v in flags.items())}) to {tree}'
if not any(flags.values()):
    print(f'Applied nothing of kw-v29-mem {summary}')
    sys.exit()
if (tree / 'src/jit-emitter.zig').exists():
    raise ValueError('Apply kw-v26-emitter.py after kw-v29-mem.py')
if not (tree / 'src/emu/kwv27.zig').exists():
    raise ValueError('Apply kw-v27-codegen.py before kw-v29-mem.py')

out = {}


def edit(rel, replacements):
    s = (tree / rel).read_text()
    for before, after in replacements:
        if s.count(before) != 1:
            raise ValueError(f'Check {rel} (count={s.count(before)}): {before!r}')
        s = s.replace(before, after)
    out[rel] = s


out['src/emu/kwv29_mem.zig'] = '''// SPDX-License-Identifier: GPL-2.0-only
//! Flags of the v29 memory path (kw-v29-mem.py), and the parts of its data-TLB
//! checks that need nothing of the engine but its emitter.
const std = @import("std");
''' + ''.join(f'pub const {k} = {str(v).lower()};\n' for k, v in flags.items()) + '''
/// A shared check that crosses a page end hands its op back, at about the
/// cost of 300 single checks: `span_limit` of them within 2^18 guest
/// instructions (counted from a multiple of it) cost more than sharing saves.
pub const span_limit = 16;
const window_shift = 18;
/// Block pcs hash to a counter: instructions >> window_shift, then 5 bits of
/// count; or `narrow`, for good.
/// shortcut: a pc shares its counter with others and marks are never taken
/// back, make the table bigger if single checks spread in long sessions.
pub const n_marks = 4096;
pub const narrow: u32 = std.math.maxInt(u32);

pub fn markIndex(pc: u64) usize {
    return @intCast(((pc >> 2) ^ (pc >> 14)) & (n_marks - 1));
}

/// Count one such hand-back; true: the module must go.
pub fn straddled(mark: *u32, icount: u64) bool {
    // Compiled before the mark was made, and installed after.
    if (mark.* == narrow) return true;
    const window = @as(u32, @truncate(icount >> window_shift)) << 5;
    if (mark.* & ~@as(u32, 31) != window) mark.* = window;
    mark.* += 1;
    if (mark.* & 31 < span_limit) return false;
    mark.* = narrow;
    return true;
}

/// What a check covers: one access, several (which must not run on from a
/// copy: a store may come between them), or one V load, which may.
pub const Kind = enum { one, span, split };

/// Cpu.jitReadFill's request: the access size, and whether it may copy.
pub const may_split: u64 = 1 << 16;

/// Offsets from struct kw_cpu, and locals of compiled code.
pub const Layout = struct {
    tlb_r: u64,
    /// Byte offset of an entry from the address bits above 8.
    mask: u64,
    fill_fn: u64,
    span_flag: u64,
    x: u32,
    cpu: u32,
    va: u32,
    entry: u32,
};

/// The parts of a check, for the address in local `at.va`. An operand is an
/// i32 on a memory32 host, else an i64.
pub fn Checks(comptime Emit: type, comptime W: type, comptime at: Layout) type {
    return struct {
        fn native(e: *const Emit) bool {
            return mem32 and e.mem32;
        }

        /// 1 (i32) unless the entry maps the page of the access's last byte.
        /// `at.entry` keeps cpu + the entry's offset.
        pub fn miss(e: *Emit, tlb_off: u64, size: u64) void {
            e.get(at.cpu);
            if (native(e)) {
                e.op(W.i32_wrap);
                e.get(at.va);
                e.op(W.i32_wrap);
                e.k32(8);
                e.op(W.i32_shr_u);
                e.k32(@intCast(at.mask));
                e.op(W.i32_and);
                e.op(W.i32_add);
                e.op(W.i64_ext_u);
            } else {
                e.get(at.va);
                e.k64(8);
                e.op(W.i64_shr_u);
                e.k64(at.mask);
                e.op(W.i64_and);
                e.op(W.i64_add);
            }
            e.tee(at.entry);
            e.addr();
            e.mem(W.i64_load, 3, tlb_off);
            e.get(at.va);
            if (size > 1) {
                e.k64(size - 1);
                e.op(W.i64_add);
            }
            e.k64(12);
            e.op(W.i64_shr_u);
            e.op(W.i64_ne);
        }

        /// The operand for `at.va`, from the entry `miss` found (its `add` is
        /// kept in local `save`).
        pub fn host(e: *Emit, tlb_off: u64, save: ?u32) void {
            e.get(at.entry);
            e.addr();
            if (native(e)) {
                e.mem(W.i32_load, 2, tlb_off + 8);
                if (save) |la| {
                    e.op(W.i64_ext_u);
                    e.tee(la);
                    e.op(W.i32_wrap);
                }
                e.get(at.va);
                e.op(W.i32_wrap);
                e.op(W.i32_add);
            } else {
                e.mem(W.i64_load, 3, tlb_off + 8);
                if (save) |la| e.tee(la);
                e.get(at.va);
                e.op(W.i64_add);
                e.addr();
            }
        }

        /// The operand for `at.va`, from an entry's `add` in local `la`.
        pub fn cached(e: *Emit, la: u32) void {
            e.get(at.va);
            if (native(e)) e.op(W.i32_wrap);
            e.get(la);
            if (native(e)) {
                e.op(W.i32_wrap);
                e.op(W.i32_add);
            } else {
                e.op(W.i64_add);
                e.addr();
            }
        }

        pub fn fills(e: *const Emit, tlb_off: u64) bool {
            return refill and e.table and tlb_off == at.tlb_r;
        }

        /// Cpu.jitReadFill(x, cpu, va, req). Its index comes from struct
        /// kw_cpu: the emitter in a worker does not know the kernel's table.
        pub fn call(e: *Emit, req: u64) void {
            e.get(at.x);
            e.get(at.cpu);
            e.get(at.va);
            e.k64(req);
            e.get(at.cpu);
            e.addr();
            if (e.mem32) e.mem(W.i32_load, 2, at.fill_fn) else e.mem(W.i64_load, 3, at.fill_fn);
            e.op(W.call_indirect);
            e.uleb(0); // type 0
            e.uleb(0); // table 0
        }

        /// First in the arm of a miss: leave the arm if the helper filled the
        /// entry, else go on (to hand the op back).
        pub fn fill(e: *Emit, tlb_off: u64, size: u64, kind: Kind) void {
            if (coalesce and kind == .span) {
                // span_flag = the accesses cross a page end
                e.get(at.cpu);
                e.addr();
                e.get(at.va);
                e.k64(4095);
                e.op(W.i64_and);
                e.k64(4096 - size);
                e.op(W.i64_gt_u);
                e.mem(W.i32_store, 2, at.span_flag);
            }
            if (!fills(e, tlb_off)) return;
            call(e, size);
            e.k64(0);
            e.op(W.i64_ne);
            e.hintBr(true);
            e.uleb(0);
        }
    };
}
'''

edit('src/emu/kwemu.zig', [
    ('''    noinline fn loadSlow(self: *Cpu, comptime T: type, va: u64) core.Error!T {
''',
     '''    /// v29: a compiled load of `req` bytes at va missed the read TLB. Fill
    /// the entry as `loadSlow` would and return va's host address, or 0 to
    /// hand the load back: the interpreter raises the fault, and it does
    /// accesses across a page end, except (`may_split`) those that compiled
    /// code runs on with from a copy. Called through env.table (type 0).
    pub fn jitReadFill(x: u64, cpu: u64, va: u64, req: u64) callconv(.c) u64 {
        _ = x;
        const self: *Cpu = @ptrFromInt(@as(usize, @intCast(cpu)));
        const size = req & (v29.may_split - 1);
        const second = (va | page_mask) +% 1;
        const n0 = second -% va; // wraps for an access that crosses 2^64
        if (n0 >= size) return self.readHost(va) catch 0;
        if (req & v29.may_split == 0) return 0;
        const b0 = self.readHost(va) catch return 0;
        const b1 = self.readHost(second) catch return 0;
        const buf = std.mem.asBytes(&self.priv.jit.split);
        for (buf[0..@intCast(size)], 0..) |*b, k| b.* = if (k < n0) hostLoad(u8, b0 + k) else hostLoad(u8, b1 + (k - n0));
        return @intFromPtr(buf);
    }

    noinline fn loadSlow(self: *Cpu, comptime T: type, va: u64) core.Error!T {
'''),
    ('''const jc = @import("jitcore.zig");
''',
     '''const jc = @import("jitcore.zig");
const v29 = @import("kwv29_mem.zig");
'''),
])

edit('src/emu/jitcore.zig', [
    ('''pub const policy = @import("kwv27_policy.zig");
''',
     '''pub const policy = @import("kwv27_policy.zig");
pub const v29 = @import("kwv29_mem.zig");
'''),
    ('''/// The engine compiles both WebAssembly wide multiply instructions.
''',
     '''/// v29, never from the host: set while a region is emitted that must not
/// share data-TLB checks (`spanHandBack`). In the caps, a region descriptor
/// takes it to the emitter.
pub const cap_narrow: u32 = 1 << 31;
/// The engine compiles both WebAssembly wide multiply instructions.
'''),
    ('''    from: if (policy.visits) u32 else extern struct {},
} else extern struct {};
''',
     '''    from: if (policy.visits) u32 else extern struct {},
    /// v29: table index of Cpu.jitReadFill, and where that copies the bytes
    /// of a V load that crosses a page end.
    fill_fn: u64,
    split: [8]u64,
    /// v29: the last shared check that missed crossed a page end / how often
    /// that happened, by pc (`v29.straddled`).
    span_flag: u32,
    spans: [v29.n_marks]u32,
} else extern struct {};
'''),
    ('''    st.chain = fits and st.caps & cap_available != 0 and st.caps & cap_chain != 0 and st.caps & cap_tail != 0 and st.caps & cap_table != 0;
''',
     '''    st.chain = fits and st.caps & cap_available != 0 and st.caps & cap_chain != 0 and st.caps & cap_tail != 0 and st.caps & cap_table != 0;
    if (v29.refill) st.fill_fn = @intFromPtr(&Cpu.jitReadFill);
'''),
    ('''pub inline fn handedBack(cpu: *Cpu) void {
    cpu.priv.jit.handbacks += 1;
}
''',
     '''pub inline fn handedBack(cpu: *Cpu) void {
    cpu.priv.jit.handbacks += 1;
    if (v29.coalesce and cpu.priv.jit.span_flag != 0) spanHandBack(cpu);
}

/// v29: ... because a check shared by several accesses crossed a page end.
/// Where that keeps happening the region is compiled again, on its next
/// pass, with a check per access (`cap_narrow`).
noinline fn spanHandBack(cpu: *Cpu) void {
    @branchHint(.cold);
    const st = &cpu.priv.jit;
    st.span_flag = 0;
    const i = lastSlot(cpu);
    if (st.owner[i] == 0 or !v29.straddled(&st.spans[v29.markIndex(lastBlock(cpu).pc)], cpu.icount)) return;
    const members = st.members[i];
    freeSlot(cpu, i, .other);
    for (members) |m| {
        if (m == 0) continue;
        const b = &cpu.priv.blocks[m - 1];
        if (b.jx.st == st.threshold) b.jx.st = 1;
    }
}
'''),
    ('''                    .wide_mul = st.caps & cap_wide_mul != 0,
''',
     '''                    .wide_mul = st.caps & cap_wide_mul != 0,
                    .narrow = st.caps & cap_narrow != 0,
'''),
    ('''            last_k32_start: usize = 0,
''',
     '''            /// v29: every load and store has its own data-TLB check.
            narrow: bool = false,
            last_k32_start: usize = 0,
'''),
    ('''            /// Raw data-TLB lookup: leaves i64 host address on the stack (before e.addr()),
            /// optionally caching (vpn, add) into (save_vpn, save_add) after the check passes.
            pub fn tlbCheckRaw(e: *Emit, k: usize, pc: u64, tlb_off: u64, size: u64, save_vpn: ?u32, save_add: ?u32) void {
                e.get(l_cpu);
                e.get(I.l_va);
                e.k64(8);
                e.op(W.i64_shr_u);
                e.k64(dtlb_mask);
                e.op(W.i64_and);
                e.op(W.i64_add);
                e.tee(I.l_e);
                e.addr();
                e.mem(W.i64_load, 3, tlb_off); // tag
                e.get(I.l_va);
                if (size > 1) {
                    e.k64(size - 1);
                    e.op(W.i64_add);
                }
                e.k64(12);
                e.op(W.i64_shr_u);
                e.op(W.i64_ne);
                e.hintIf(W.void_t, false);
                e.handBack(k, pc);
''',
     '''            /// `tlbCheck`, optionally caching (vpn, add) into (save_vpn, save_add)
            /// after the check passes.
            pub fn tlbCheckRaw(e: *Emit, k: usize, pc: u64, tlb_off: u64, size: u64, kind: v29.Kind, save_vpn: ?u32, save_add: ?u32) void {
                Tlb.miss(e, tlb_off, size);
                if (kind == .split and Tlb.fills(e, tlb_off)) return e.tlbCheckSplit(k, pc, size, save_vpn, save_add);
                e.hintIf(W.void_t, false);
                Tlb.fill(e, tlb_off, size, kind);
                e.handBack(k, pc);
'''),
    ('''                    e.k64(~@as(u64, 4095));
                    e.op(W.i64_and);
                    e.set(lv);
                }
                e.get(I.l_e);
                e.addr();
                e.mem(W.i64_load, 3, tlb_off + 8); // add
                if (save_add) |la| e.tee(la);
                e.get(I.l_va);
                e.op(W.i64_add);
            }

            pub fn tlbCheck(e: *Emit, k: usize, pc: u64, tlb_off: u64, size: u64) void {
                e.tlbCheckRaw(k, pc, tlb_off, size, null, null);
                e.addr();
            }
''',
     '''                    e.k64(~@as(u64, 4095));
                    e.op(W.i64_and);
                    e.set(lv);
                }
                Tlb.host(e, tlb_off, save_add);
            }

            /// v29: the rest of a V load's check. The helper's result is the
            /// operand: across a page end, that of a copy. What is cached is
            /// the first page's entry in either case.
            fn tlbCheckSplit(e: *Emit, k: usize, pc: u64, size: u64, save_vpn: ?u32, save_add: ?u32) void {
                e.hintIf(if (e.mem32) W.i32_t else W.i64_t, false);
                Tlb.call(e, size | v29.may_split);
                e.tee(I.l_code); // free until an exit sets it
                e.op(W.i64_eqz);
                e.hintIf(W.void_t, false);
                e.handBack(k, pc);
                e.close();
                if (save_add) |la| {
                    Tlb.host(e, tlb_r_off, la);
                    e.op(W.drop);
                }
                e.get(I.l_code);
                e.addr();
                e.op(W.@"else");
                Tlb.host(e, tlb_r_off, save_add);
                e.close();
                const lv = save_vpn orelse return;
                e.get(I.l_va);
                e.k64(~@as(u64, 4095));
                e.op(W.i64_and);
                e.set(lv);
            }

            pub fn tlbCheck(e: *Emit, k: usize, pc: u64, tlb_off: u64, size: u64) void {
                e.tlbCheckRaw(k, pc, tlb_off, size, .one, null, null);
            }

            pub const Tlb = v29.Checks(Emit, W, .{
                .tlb_r = tlb_r_off,
                .mask = dtlb_mask,
                .fill_fn = jit_off + @offsetOf(State, "fill_fn"),
                .span_flag = jit_off + @offsetOf(State, "span_flag"),
                .x = l_x,
                .cpu = l_cpu,
                .va = I.l_va,
                .entry = I.l_e,
            });
'''),
    ('''            /// if mapped in single page (and code_flag == 0 for writes), stores
            /// `I.l_va + entry.add` into `dst_host`; otherwise clears `ok_local = 0`.
''',
     '''            /// stores `I.l_va + entry.add` into `dst_host`, and clears `ok_local`
            /// unless they are mapped in a single page (and code_flag == 0 for
            /// writes). v29: a read that misses fills the entry.
'''),
    ('''                // Single-page containment (also rules out u64 wrap): (va & 4095) <= 4096 - size
                e.get(I.l_va);
                e.k64(4095);
                e.op(W.i64_and);
                e.k64(4096 - size);
                e.op(W.i64_le_u);
                // D-TLB tag check: entry.tag == (va >> 12) (for writes, rejects code_flag too!)
                e.get(l_cpu);
                e.get(I.l_va);
                e.k64(8);
                e.op(W.i64_shr_u);
                e.k64(dtlb_mask);
                e.op(W.i64_and);
                e.op(W.i64_add);
                e.tee(I.l_e);
                e.addr();
                e.mem(W.i64_load, 3, tlb_off);
                e.get(I.l_va);
                e.k64(12);
                e.op(W.i64_shr_u);
                e.op(W.i64_eq);
                e.op(W.i32_and);
                e.hintIf(W.void_t, true);
                e.get(I.l_e);
                e.addr();
                e.mem(W.i64_load, 3, tlb_off + 8);
                e.get(I.l_va);
                e.op(W.i64_add);
                e.set(dst_host);
                e.op(W.@"else");
                e.k64(0);
                e.set(ok_local);
                e.close();
            }
''',
     '''                Tlb.miss(e, tlb_off, 1);
                // Single-page containment (also rules out u64 wrap): (va & 4095) <= 4096 - size
                e.get(I.l_va);
                e.k64(4095);
                e.op(W.i64_and);
                e.k64(4096 - size);
                e.op(W.i64_gt_u);
                e.op(W.i32_or);
                e.hintIf(W.void_t, false);
                Tlb.fill(e, tlb_off, size, .one);
                e.k64(0);
                e.set(ok_local);
                e.close();
                // Not in an arm: a merge would hide from the engine that the
                // local is a zero-extended i32.
                Tlb.host(e, tlb_off, null);
                if (e.mem32) e.op(W.i64_ext_u);
                e.set(dst_host);
            }
'''),
    ('''        fn install(cpu: *Cpu, rg: *Region, page: u64, grow: ?u32) void {
            const st = &cpu.priv.jit;
''',
     '''        fn install(cpu: *Cpu, rg: *Region, page: u64, grow: ?u32) void {
            const st = &cpu.priv.jit;
            if (v29.coalesce) for (rg.idx[0..rg.n]) |x| {
                if (st.spans[v29.markIndex(cpu.priv.blocks[x].pc)] == v29.narrow) st.caps |= cap_narrow;
            };
            defer st.caps &= ~cap_narrow;
'''),
    ('''    pub const i64_store32 = 0x3e;
''',
     '''    pub const i64_store32 = 0x3e;
    pub const call_indirect = 0x11;
'''),
])

mem = [
    ('''const vec = @import("vec.zig");
''',
     '''const vec = @import("vec.zig");
const v29 = jc.v29;
'''),
    # ---- shared checks
    ('''    const b_active = if (write) &e.x.mem.wbatch_active else &e.x.mem.batch_active;
    const b_min = if (write) &e.x.mem.wbatch_min else &e.x.mem.batch_min;
    const b_end = if (write) &e.x.mem.wbatch_end else &e.x.mem.batch_end;
    const b_mask = if (write) &e.x.mem.wbatch_mask else &e.x.mem.batch_mask;
    const b_loc: u32 = if (write) cm.l_wbhost else l_bhost;
''',
     '''    // v29: a batch whose last load was forwarded from a register has ended too.
    if (v29.coalesce) for ([_]Lane{ reads(e), writes(e) }) |l| {
        if (l.end.* < at.k) l.active.* = false;
    };
    const lane = if (write or inWrites(e, at.k)) writes(e) else reads(e);
    const b_active = lane.active;
    const b_min = lane.min;
    const b_end = lane.end;
    const b_mask = lane.mask;
    const b_loc = lane.loc;
'''),
    ('''    if (!b_active.* and at.k < 64) {
''',
     '''    if (!b_active.* and at.k < 64 and !e.narrow) {
'''),
    ('''                var mask: u64 = @as(u64, 1) << @intCast(at.k);
                var j: usize = at.k + 1;
''',
     '''                var mask: u64 = @as(u64, 1) << @intCast(at.k);
                // v29: loads and stores share a write check. No branch is
                // crossed, so the store would need that check anyway, and
                // where it fails the interpreter goes on from this op.
                const mix = v29.coalesce and (f0.write or !e.x.mem.wbatch_active);
                var any_write = f0.write;
                var j: usize = at.k + 1;
'''),
    ('''                        if (fj.base == f0.base and fj.write == f0.write) {
                            if (fj.off < -4096 or fj.off > 65536) break;
                            const nmin = @min(min_off, fj.off);
                            const nmax = @max(max_end, fj.off + @as(i64, @intCast(fj.size)));
                            const nspan = nmax - nmin;
                            if (f0.base != 31 and nmin < 0 and nmax > 0) break;
                            if (base_written and (nmin < 0 or nspan > 64)) break;
                            if (nspan <= 1024) {
                                min_off = nmin;
                                max_end = nmax;
                                end_k = j;
                                mask |= @as(u64, 1) << @intCast(j);
                                if (fj.writes_base) break;
                                continue;
                            }
                            break;
                        }
''',
     '''                        const same = fj.write == f0.write;
                        const has = f0.write and !fj.write and e.x.mem.batch_active and e.x.mem.batch_mask >> @intCast(j) & 1 != 0;
                        if (fj.base == f0.base and (same or (mix and !has))) {
                            const far = fj.off < -4096 or fj.off > 65536;
                            const nmin = if (far) min_off else @min(min_off, fj.off);
                            const nmax = if (far) max_end else @max(max_end, fj.off + @as(i64, @intCast(fj.size)));
                            const nspan = nmax - nmin;
                            const grown = nmin != min_off or nmax != max_end;
                            const fits = !far and nspan <= 1024 and
                                (v29.coalesce or f0.base == 31 or nmin >= 0 or nmax <= 0) and
                                (!base_written or (nmin >= 0 and nspan <= 64 and (same or !grown)));
                            if (fits) {
                                min_off = nmin;
                                max_end = nmax;
                                end_k = j;
                                mask |= @as(u64, 1) << @intCast(j);
                                any_write = any_write or fj.write;
                                if (fj.writes_base) break;
                                continue;
                            }
                            if (same) break;
                        }
'''),
    ('''                    tlbFastBase(e, at, write, span, f0.base == 31);
                    if (e.mem32) e.op(W.i64_ext_u);
                    e.tee(b_loc);
                    e.addr();
                    b_active.* = true;
                    b_min.* = min_off;
                    b_end.* = end_k;
                    b_mask.* = mask;
                    return .{ .off = @intCast(f0.off - min_off), .loc = b_loc };
''',
     '''                    tlbFastKind(e, at, any_write, span, f0.base == 31, .span);
                    const l = if (any_write) writes(e) else reads(e);
                    if (e.mem32) e.op(W.i64_ext_u);
                    e.tee(l.loc);
                    e.addr();
                    l.active.* = true;
                    l.min.* = min_off;
                    l.end.* = end_k;
                    l.mask.* = mask;
                    return .{ .off = @intCast(f0.off - min_off), .loc = l.loc };
'''),
    ('''fn resolveFixedEx(e: *Emit, o: Op, at: At, write: bool, size: u64) Resolved {
''',
     '''/// The batch of a direction (`Ext`), with its host address's local.
const Lane = struct { active: *bool, min: *i64, end: *usize, mask: *u64, loc: u32 };
fn reads(e: *Emit) Lane {
    const x = &e.x.mem;
    return .{ .active = &x.batch_active, .min = &x.batch_min, .end = &x.batch_end, .mask = &x.batch_mask, .loc = l_bhost };
}
fn writes(e: *Emit) Lane {
    const x = &e.x.mem;
    return .{ .active = &x.wbatch_active, .min = &x.wbatch_min, .end = &x.wbatch_end, .mask = &x.wbatch_mask, .loc = cm.l_wbhost };
}
/// v29: op k is in the active write batch (also if it is a load).
fn inWrites(e: *const Emit, k: usize) bool {
    return v29.coalesce and e.x.mem.wbatch_active and k < 64 and e.x.mem.wbatch_mask >> @intCast(k) & 1 != 0;
}

fn resolveFixedEx(e: *Emit, o: Op, at: At, write: bool, size: u64) Resolved {
'''),
    # ---- one check
    ('''        vaImm(e, o.b, o.imm);
    }
    tlbFastBase(e, at, write, size, o.b == 31);
    return .{ .off = 0, .loc = null };
''',
     '''        vaImm(e, o.b, o.imm);
    }
    tlbFastKind(e, at, write, size, o.b == 31, switch (o.h) {
        .ldr_v, .ldr_q_i, .ldr_q_w, .ldp_q, .ldp_q_w => .split,
        else => .one,
    });
    return .{ .off = 0, .loc = null };
'''),
    ('''pub fn tlbFastBase(e: *Emit, at: At, write: bool, size: u64, is_sp: bool) void {
''',
     '''pub fn tlbFastBase(e: *Emit, at: At, write: bool, size: u64, is_sp: bool) void {
    tlbFastKind(e, at, write, size, is_sp, .one);
}

fn tlbFastKind(e: *Emit, at: At, write: bool, size: u64, is_sp: bool, kind: v29.Kind) void {
'''),
    ('''            e.tlbCheckRaw(at.k, at.pc, tlb_off, size, lv, la);
            e.addr();
''',
     '''            e.tlbCheckRaw(at.k, at.pc, tlb_off, size, kind, lv, la);
'''),
    ('''            e.tlbCheck(at.k, at.pc, tlb_off, size);
        }
        return;
''',
     '''            e.tlbCheckRaw(at.k, at.pc, tlb_off, size, kind, null, null);
        }
        return;
'''),
    ('''    e.hintIf(W.i64_t, true);
    e.get(cm.l_va);
    e.get(la);
    e.op(W.i64_add);
    e.op(W.@"else");
    e.tlbCheckRaw(at.k, at.pc, tlb_off, size, if (more) lv else null, if (more) la else null);
    e.close();
    e.addr();
''',
     '''    const operand: u8 = if (e.mem32) W.i32_t else W.i64_t;
    // Not a hint around the helper's call: V8 would save all registers on
    // the way into an unlikely arm with a call, also if the entry then hits.
    if (Emit.Tlb.fills(e, tlb_off)) e.open(W.@"if", operand) else e.hintIf(operand, true);
    Emit.Tlb.cached(e, la);
    e.op(W.@"else");
    e.tlbCheckRaw(at.k, at.pc, tlb_off, size, kind, if (more) lv else null, if (more) la else null);
    e.close();
'''),
    ('''                if (o.e == 1) vaIndex(e, o, o.f) else vaReg(e, o.b, o.c, o.f, o.g, o.imm);
                tlbFastBase(e, at, false, n, o.b == 31);
''',
     '''                if (o.e == 1) vaIndex(e, o, o.f) else vaReg(e, o.b, o.c, o.f, o.g, o.imm);
                tlbFastKind(e, at, false, n, o.b == 31, .split);
'''),
    ('''                    vaIndex(e, o, o.f);
                    tlbFastBase(e, at, false, 16, o.b == 31);
''',
     '''                    vaIndex(e, o, o.f);
                    tlbFastKind(e, at, false, 16, o.b == 31, .split);
'''),
    ('''                    vaReg(e, o.b, o.c, o.e, o.f, o.imm);
                    tlbFastBase(e, at, false, 16, o.b == 31);
''',
     '''                    vaReg(e, o.b, o.c, o.e, o.f, o.imm);
                    tlbFastKind(e, at, false, 16, o.b == 31, .split);
'''),
    ('''            const in_batch = e.x.mem.batch_active and at.k < 64 and (e.x.mem.batch_mask & (@as(u64, 1) << @intCast(at.k))) != 0;
            if (e.simd and !is_hoisted and !in_batch and o.b != 31) {
''',
     '''            const in_batch = inWrites(e, at.k) or (e.x.mem.batch_active and at.k < 64 and (e.x.mem.batch_mask & (@as(u64, 1) << @intCast(at.k))) != 0);
            const alone = !is_hoisted and !in_batch and o.b != 31;
            const split = Emit.Tlb.fills(e, jc.tlb_r_off);
            if (e.simd and alone and !split) {
'''),
    ('''            const res: Resolved = if (o.h == .ldp_q_w and o.e != 0) blk: {
                vaIndex(e, o, o.e);
                tlbFastBase(e, at, false, 32, o.b == 31);
                break :blk .{ .off = 0, .loc = null };
            } else resolveFixedEx(e, o, at, false, 32);
''',
     '''            const res: Resolved = if ((o.h == .ldp_q_w and o.e != 0) or (e.simd and alone)) blk: {
                if (o.h == .ldp_q_w) vaIndex(e, o, o.e) else vaImm(e, o.b, o.imm);
                tlbFastKind(e, at, false, 32, o.b == 31, .split);
                break :blk .{ .off = 0, .loc = null };
            } else resolveFixedEx(e, o, at, false, 32);
'''),
]
edit('src/a64/jit/mem.zig', mem)

# zig test runs the test file at the tree's root; zig build test also runs its
# Integration against the real wasm64 JIT.
name = 'kw-v29-mem-test.zig'
source = (here / name).read_text()
out[name] = source
out['src/a64/jit/' + name] = source.replace('src/emu/', '../../emu/')
edit('src/a64/jit/tests.zig', [
    # Still a hand-back when a load that misses the TLB is not.
    ('''    // movi, movi (compiled), a load missing the data TLB (handed back),
''',
     '''    // movi, movi (compiled), a load across a page end (handed back),
'''),
    ('''    m.mapData(0x40000, 1);
    m.regs.x[5] = 0x40000;
    m.regs.x[6] = 9;
    m.code(0x10000, &.{ movz_x0_1, movz_x1_5, ldr_x6_x5, add_x4_x1_xzr, svc });
''',
     '''    m.mapData(0x40000, 2);
    m.regs.x[5] = 0x40ffc;
    m.regs.x[6] = 9;
    m.code(0x10000, &.{ movz_x0_1, movz_x1_5, ldr_x6_x5, add_x4_x1_xzr, svc });
'''),
])
out['src/a64/jit/tests.zig'] += '''
comptime {
    if (jc.enabled) _ = @import("kw-v29-mem-test.zig").Integration(mach, kwemu, jc, @import("kindtest.zig"));
}
'''
for rel, text in out.items():
    (tree / rel).write_text(text)
print(f'Applied kw-v29-mem {summary}')
