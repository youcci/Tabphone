    // One bit per two-way instruction translation set. Filling an entry
    // always marks its set. A range flush may leave a spurious bit, but
    // entries in untouched sets have invalid tags and zero generations.
    // The JIT and decoder keep using the normal two generation checks.
    const ExecSets = struct {
        group: usize = 0,
        remaining: u64 = 0,

        inline fn next(it: *ExecSets, cpu: *Cpu) ?*[2]XTlb {
            while (it.remaining == 0) {
                if (it.group == cpu.priv.exec_sets.len) return null;
                it.remaining = cpu.priv.exec_sets[it.group];
                it.group += 1;
            }
            const i = (it.group - 1) * 64 + @ctz(it.remaining);
            it.remaining &= it.remaining - 1;
            return cpu.priv.tlb_x[2 * i ..][0..2];
        }
    };

    fn flushExec(self: *Cpu) void {
        var it: ExecSets = .{};
        while (it.next(self)) |pair| {
            for (pair) |*x| {
                x.tag = invalid_tag;
                x.gen = 0;
            }
        }
        // Keep this freestanding. The kernel does not import memset.
        const words: [*]volatile u64 = &self.priv.exec_sets;
        for (0..self.priv.exec_sets.len) |i| words[i] = 0;
    }

