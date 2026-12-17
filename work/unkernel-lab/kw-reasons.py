# SPDX-License-Identifier: GPL-2.0-or-later
"""Sample the JIT state on decoded interrupt exits. Only build in a scratch tree."""
from pathlib import Path
import hashlib
import sys
import subprocess

target=Path(sys.argv[1]).resolve()
for path,digest in {
    'src/emu/kwemu.zig':'f6e1e9b6d63ec588dbc0384e7660557bd2a2750117342f5bc26cde8d707adfb9',
    'src/emu/jitcore.zig':'983e440ee30537d4f9b445c6efabd337c83c07a38da731e7240d5242125a5cb1',
    'src/a64/run.zig':'4443f49de1c39569c0411b4157e7232edc9b6cac1daa539f9483be66b9ae7933',
    'include/kw_emu.h':'323a6277d55135cedbbbb6e42d924e6dded49081e770d79addc26b19a58f1eff',
}.items():
    if hashlib.sha256(Path(path).read_bytes()).hexdigest()!=digest:
        raise ValueError(f'Check CPU profiler input {path}')
subprocess.run([sys.executable,'kw-fold.py',target],check=True)

def patch(path,marker,after,n=1):
    p=target/path
    src=p.read_text()
    if src.count(marker)!=n:
        raise ValueError(f'Check {path} near {marker}')
    p.write_text(src.replace(marker,after))

core='src/emu/kwemu.zig'
jit='src/emu/jitcore.zig'
tier='src/a64/tier.zig'
run='src/a64/run.zig'
# The original nursery, ring, compiler pool and cpu-relative offsets stay put.
patch('include/kw_emu.h','#define KW_CPU_SIZE (9 * 1024 * 1024)',
      '#define KW_CPU_SIZE ((9 * 1024 + 256) * 1024)')
patch(core,'pub const cpu_size: usize = 9 << 20;','pub const cpu_size: usize = (9 << 20) + (256 << 10);')
patch(core,'    a64: a64_state.Priv,','''    a64: a64_state.Priv,
    losses: [8192]Loss,

    const Loss = extern struct { pc: u64, host: u64, why: u32 };
    fn lossIndex(pc: u64) usize {
        return @intCast(((pc >> 2) ^ (pc >> 15) ^ (pc >> 28)) & 8191);
    }

    pub fn recordLoss(self: *@This(), b: *const Block, why: u32) void {
        self.losses[lossIndex(b.pc)] = .{ .pc = b.pc, .host = b.host, .why = why };
    }
    pub fn recentLoss(self: *const @This(), b: *const Block) u32 {
        const row = self.losses[lossIndex(b.pc)];
        if (row.why == 0 or row.pc != b.pc) return 0;
        if (row.host != b.host) return 8;
        return row.why;
    }''')
# Keep the last known release on this virtual CPU. No pointers leave it.
patch(core,'        if (jc.enabled) jc.drop(self, b);', '''        if (jc.enabled and b.jx.st >= jc.compiled)
            self.priv.recordLoss(b, if (pc != b.pc) 1 else if (host != b.host) 2 else 3);
        if (jc.enabled) jc.drop(self, b);''')
patch(jit,'        if (slotOf(b) == i + 1) b.jx.st = st.threshold;', '''        if (slotOf(b) == i + 1) {
            cpu.priv.recordLoss(b, switch (why) {
                .clock => 4, .ring => 5, .grow, .exit_grow => 6, .other => 7,
            });
            b.jx.st = st.threshold;
        }''')
patch(jit,'        dropMember(cpu, b, .ring);','''        cpu.priv.recordLoss(b, 5);
        dropMember(cpu, b, .ring);''')
marker='/// The event of a trapped instruction'
patch(tier,marker,'''// Only reached on the decoded interrupt exit. Compiled members here
// handed the pass back. The incoming op is the first op interpreted,
// which can be partway through the block. The loss table is observational.
noinline fn decodedStop(cpu: *Cpu, b: *const Block, begin: [*]const Op) u32 {
    if (jc.enabled) {
        const state = b.jx.st;
        const limit = cpu.priv.jit.threshold;
        const ok = jit.supported(begin[0]);
        const tag: u32 = if (state >= jc.compiled)
            (if (ok) @as(u32, 2) else 3)
        else if (state == jc.never)
            (if (ok) @as(u32, 4) else 5)
        else if (!ok) 6 else 1;
        const heat: u32 = if (state != jc.never and state < jc.compiled) limit -| state else 0;
        const loss = if (state < jc.compiled) cpu.priv.recentLoss(b) else 0;
        cpu.priv.a64._stop_pad = tag | (loss << 4) | (@as(u32, b.ninsn - 1) << 8) |
            (@as(u32, std.math.log2_int(u32, heat | 1)) << 14) |
            (@as(u32, std.math.log2_int(u32, limit | 1)) << 19) |
            (@as(u32, @intFromEnum(begin[0].h)) << 24);
    }
    return stopEvent(cpu, .interrupt, .decoded, b.pc);
}

'''+marker)
patch(tier,'return stopEvent(cpu, .interrupt, .decoded, blk.pc);','return decodedStop(cpu, blk, o);',2)
marker='    @export(&kw_debug_last_stop, .{ .name = "kw_debug_last_stop" });'
patch(run,marker,marker+'\n    @export(&tp_jit_sample, .{ .name = "tp_jit_sample" });')
marker='fn kw_debug_last_stop(cpu: *Cpu, block: *u64) callconv(.c) u32 {'
patch(run,marker,'''fn tp_jit_sample(cpu: *Cpu) callconv(.c) u32 {
    if (cpu.priv.a64.stop_tier != @intFromEnum(tier.StopTier.decoded)) return 0;
    return cpu.priv.a64._stop_pad;
}

'''+marker)
with (target/'src/a64/tier_tests.zig').open('a') as f:
    f.write('\n'+Path('kw-reasons-test.zig').read_text())

