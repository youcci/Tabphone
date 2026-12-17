# SPDX-License-Identifier: GPL-2.0-or-later
"""Build a diagnostic interpreter that counts adjacent operation classes."""
from pathlib import Path
import hashlib
import shutil
import sys

target = Path(sys.argv[1]).resolve()
pins = {
    'src/a64/opexec.zig':'c90d41d3d333c73b6a9e309abb2a90fe431ae1f9bd67174760537cfb8214d562',
    'src/emu/kwemu.zig':'f6e1e9b6d63ec588dbc0384e7660557bd2a2750117342f5bc26cde8d707adfb9',
}
for path, digest in pins.items():
    if hashlib.sha256(Path(path).read_bytes()).hexdigest() != digest:
        raise ValueError(f'Unexpected unkernel source {path}')
target.mkdir()
for name in ['src','kernel','test','include']:
    shutil.copytree(name, target/name, symlinks=True)
for name in ['build.zig','build.zig.zon']:
    shutil.copyfile(name,target/name)
(target/'vendor').symlink_to(Path.cwd()/'vendor',target_is_directory=True)

# The 768-word tail normally holds instruction encodings. In the diagnostic
# kernel alone, replace it with 27x27 transition counts, 27 block entries
# and a format marker. Keep all existing tests of the word table intact.
p = target/'src/emu/kwemu.zig'
s = p.read_text()
a = s.index('    if (!stats_on) return;',s.index('pub fn countGenWord('))
p.write_text(s[:a]+'''    if (!@import("builtin").is_test) return;
'''+s[a:])

p = target/'src/a64/opexec.zig'
s = p.read_text()
a = s.index('/// Run the ops from')
s = s[:a]+'''// Keep in sync with pairClasses in kw-counters.mjs. The first op in
// each interpreter invocation (including a JIT hand-back) starts row 27.
const tracking = kwemu.stats_on and !@import("builtin").is_test;
fn pairClass(comptime h: H) usize {
    return switch (h) {
        .nop => 0,
        .movi => 1,
        .movk => 2,
        .mov => 3,
        .add_i => 4,
        .adds_i => 5,
        .logic_i, .ands_i => 6,
        .add_rr, .addsub_r => 7,
        .adds_rr, .addsubs_r => 8,
        .logic_r, .ands_r, .logic_ror => 9,
        .ubfm, .sbfm, .bfm, .extr, .lslv, .lsrv, .asrv, .rorv => 10,
        .csel, .ccmp => 11,
        .ldr64_i => 12,
        .ldr32_i, .ldr16_i, .ldr8_i => 13,
        .ldr8_w, .ldr16_w, .ldr32_w, .ldr64_w, .ldr8_r, .ldr16_r, .ldr32_r, .ldr64_r => 14,
        .str8_i, .str16_i, .str32_i, .str64_i, .str8_w, .str16_w, .str32_w, .str64_w,
        .str8_r, .str16_r, .str32_r, .str64_r => 15,
        .ldp64, .ldp64_w, .ldp32, .ldp32_w => 16,
        .stp64, .stp64_w, .stp32, .stp32_w => 17,
        .ldr_v, .ldr_q_i, .ldr_q_w, .ldr_q_r, .str_q_i, .str_q_w, .str_q_r,
        .ldp_q, .ldp_q_w, .stp_q, .stp_q_w => 18,
        .bcond_x, .bcond => 19,
        .cbz_x, .cbz => 20,
        .tbz_x, .tbz => 21,
        .b, .bl, .b_f, .bl_f => 22,
        .br, .blr => 23,
        .generic => 24,
        .goto => 25,
        .madd, .maddl, .umulh, .smulh, .udiv, .sdiv, .rev1, .adc => 26,
    };
}

'''+s[a:]
s = s.replace('    var o = o0;', '''    var previous: usize = 27;
    if (tracking) cpu.priv.stats.jit.gen_words[767] = 2701;
    var o = o0;''')
s = s.replace('                break :blk doOp(h, w, o, x, cpu, end_pc);','''                if (tracking) {
                    const id = comptime pairClass(h);
                    cpu.priv.stats.jit.gen_words[previous * 27 + id] += 1;
                    previous = id;
                }
                break :blk doOp(h, w, o, x, cpu, end_pc);''')
s = s.replace('                o = o0;', '''                if (tracking) previous = 27;
                o = o0;''')
p.write_text(s)
