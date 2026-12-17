    // The part of the old lap that has not been overwritten is a sequence
    // of records in [old_next, old_end). A record uses one Slot in front of
    // the decoded ops. Its low half is a Block index, its high half the next
    // record's offset. No indirection or extra generation test on a hit.
    // Code marks remain conservative, as they do after tenured evictions.
    // Normal exec revalidation and the code-store path still apply.
    fn reclaim(self: *Cpu, until: u64) void {
        const p = &self.priv;
        const stop = @min(until, p.old_end);
        var cursor = p.old_next;
        while (cursor < stop) {
            const owner = p.ops[cursor].lo;
            const next = p.ops[cursor].hi;
            std.debug.assert(next > cursor and next <= p.old_end and owner < nblocks);
            const b = &p.blocks[owner];
            // Its slot in the block table may have been reused, or the
            // ops may have moved to the tenured ring since this decode.
            if (b.op == cursor + 1) {
                if (jc.enabled) std.debug.assert(b.jx.st < jc.compiled);
                b.op = op_gone;
                b.tgen = no_tgen;
            }
            cursor = next;
        }
        p.old_next = cursor;
    }

    fn reserveDecode(self: *Cpu, comptime slots: usize) u64 {
        const p = &self.priv;
        std.debug.assert(p.nursery >= slots + 1);
        if (p.ops_used + slots + 1 > p.nursery) {
            // Different block lengths can leave a tail in the old lap.
            // Retire that tail before publishing the next lap's bounds.
            self.reclaim(p.old_end);
            p.old_end = p.ops_used;
            p.old_next = 0;
            p.ops_used = 0;
        }
        const start = p.ops_used;
        const until = start + slots + 1;
        if (p.old_next < until and p.old_next < p.old_end) self.reclaim(until);
        p.ops_used += 1;
        return start;
    }
