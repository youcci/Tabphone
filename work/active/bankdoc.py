from pathlib import Path
src=Path('README.md')
s=src.read_text().replace('Two banks within the original kernel translation cache remember separate upper page-table roots.', '''Two banks in the kernel translation cache remember separate upper page-table roots. Two banks for user translations retain the most recent lower table roots. A temporary copy in another process can leave the first process’s cached pages intact. Each bank holds 1,024 entries per access table. The total storage is unchanged.''')
src.write_text(s)
src=Path('Vetro/docs/specs/jit.md')
s=src.read_text().replace('of 2048 entries of 16 bytes `{tag: u64, addend: u64}`, index `(va >> 12) & 2047`','with two 1024-entry banks of 16-byte entries `{tag: u64, addend: u64}`, index `(va >> 12) & 1023` in the active bank').replace('Eight bytes of padding follow.', 'The 32-bit offsets of the active kernel and user banks follow at 918632 and 918636.').replace('''The software TLB entries are grouped per (EL,
half of the address space) with the table base they were filled under; a
group is emptied when its base changes.''','''The software TLB entries are grouped by EL, bank
and address half. Each EL has two banks. A change of TTBR1 at EL1 or
TTBR0 at EL0 selects the alternate bank. Rebinding one half of a bank
clears that half. Kernel copies with EL0 permissions always use the user
bank for the selected table bases, after the usual permission checks.''')
src.write_text(s)
