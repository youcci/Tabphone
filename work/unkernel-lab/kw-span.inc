// SPDX-License-Identifier: GPL-2.0-or-later
// Emit one translation for up to eight adjacent, same-kind accesses in
// this member. Only immediate addresses, no writeback and no crossing a
// base-register write. Keep every guest load/store separate and in order.
fn emitSpan(e: *Emit, o: Op, at: At) bool {
    const bytes: u64 = switch (o.h) {
        .ldp64, .stp64 => 16,
        .ldr64_i, .str64_i => 8,
        .ldr_q_i, .str_q_i => if (e.simd) 16 else return false,
        .ldp_q, .stp_q => if (e.simd) 32 else return false,
        else => return false,
    };
    const member = e.x.member;
    // Do not aggregate ops manufactured by the generic XZR-load lowering.
    if (member[at.k].h != o.h) return false;
    const load = switch (o.h) {
        .ldp64, .ldr64_i, .ldr_q_i, .ldp_q => true,
        else => false,
    };
    if (at.k >= e.x.mem.end) {
        var low = o.imm;
        var high = low +% bytes;
        var end = at.k + 1;
        const limit = @min(member.len, at.k + 8);
        while (end < limit) {
            const prev = member[end - 1];
            if (o.h == .ldp64 and (prev.a == o.b or prev.c == o.b)) break;
            if (o.h == .ldr64_i and prev.a == o.b) break;
            const next = member[end];
            if (next.h != o.h or next.b != o.b) break;
            if (next.imm == high) {
                high +%= bytes;
            } else if (next.imm +% bytes == low) {
                low = next.imm;
            } else break;
            end += 1;
        }
        if (end == at.k + 1) return false;
        // The entire span must fit the identical TLB translation, with
        // read or write permission as appropriate. Cross-page, code-page
        // write and missing translations all resume at the FIRST op, before
        // any effect. The interpreter then establishes the exact fault PC.
        vaImm(e, o.b, low);
        e.tlbCheck(at.k, at.pc, if (load) jc.tlb_r_off else jc.tlb_w_off, high -% low);
        keepHost(e);
        e.x.mem = .{ .end = end, .low = low };
    } else {
        host(e);
    }
    const offset = o.imm -% e.x.mem.low;
    const is_vec = o.h == .ldr_q_i or o.h == .str_q_i or o.h == .ldp_q or o.h == .stp_q;
    const pair = o.h == .ldp64 or o.h == .stp64 or o.h == .ldp_q or o.h == .stp_q;
    for (0..if (pair) @as(usize, 2) else 1) |i| {
        if (i != 0) host(e);
        const slot = if (i == 0) o.a else o.c;
        if (is_vec) {
            if (load) {
                vmem(e, cm.S.v128_load, offset + i * 16);
                cm.setV(e, vreg(slot));
            } else {
                cm.getV(e, vreg(slot));
                vmem(e, cm.S.v128_store, offset + i * 16);
            }
        } else if (load) {
            e.mem(W.i64_load, 0, offset + i * 8);
            cm.set(e, slot);
        } else {
            cm.get(e, slot);
            e.mem(W.i64_store, 0, offset + i * 8);
        }
    }
    return true;
}
