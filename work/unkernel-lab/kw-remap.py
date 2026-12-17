# SPDX-License-Identifier: GPL-2.0-or-later
"""Revalidate unchanged A64 blocks on a change of physical backing."""
from pathlib import Path
import hashlib
import subprocess
import sys

target=Path(sys.argv[1]).resolve()
core=Path('src/emu/kwemu.zig')
if hashlib.sha256(core.read_bytes()).hexdigest()!='f6e1e9b6d63ec588dbc0384e7660557bd2a2750117342f5bc26cde8d707adfb9':
    raise ValueError('Check CPU lookup and mark rules')
subprocess.run([sys.executable,'kw-fold.py',target],check=True)

def patch(file,before,after):
    p=target/file
    src=p.read_text()
    if src.count(before)!=1:
        raise ValueError(f'Check {file} at {before}')
    p.write_text(src.replace(before,after))

patch(core,'D.validate(cpu, b) bool          same raw instruction bits as decoded',
      'D.validate(cpu, b, host) bool    same raw words in the current executable mapping')
patch(core,'            if (b.pc == pc and b.host == host and b.op != op_gone and D.validate(self, b)) {','''            // execHost checked the *current* mapping's execute permission.
            // Keep a decoded/compiled block only after comparing every raw
            // word on that mapping. No generated code embeds a host page.
            if (b.pc == pc and b.op != op_gone and D.validate(self, b, host)) {
                b.host = host;''')
patch('src/a64/tier.zig','''    /// Same raw words at the same pcs (pc, host address: checked by the caller).
    pub fn validate(cpu: *Cpu, b: *const Block) bool {
        const page = b.host & ~page_mask;''','''    /// Compare the current executable page in decoded control-flow order.
    /// The former page may already be gone. Never read through b.host.
    pub fn validate(cpu: *Cpu, b: *const Block, host: u64) bool {
        const page = host & ~page_mask;''')
with (target/'src/a64/tier_tests.zig').open('a') as f:
    f.write('\n'+Path('kw-remap-test.zig').read_text())
