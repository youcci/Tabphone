from pathlib import Path
src=Path('Vetro/crates/vetro-jit/src')
for n in ('sys','state','translate'):
 s=Path('stretch/prebase/'+n+'.rs').read_text()
 if n=='sys':
  s=s.replace('offset, bank_offset(first) as u32','offset, (self.at + bank_offset(first)) as u32').replace('bank_offset(other) as u32','(self.cache.at + bank_offset(other)) as u32')
  for k in ('USER_BASE','KERNEL_BASE'):s=s.replace('m, at, area::'+k+', 0);','m, at, area::'+k+', at as u32);')
  s=s.replace('16 + area::tlb(1, write) as usize + state::read_u32','area::tlb(1, write) as usize + state::read_u32').replace('let bank = state::read_u32(&mem, at, area::USER_BASE) as usize;', 'let bank = state::read_u32(&mem, at, area::USER_BASE) as usize - at;').replace('read_u32(&mem, at, area::USER_BASE), 0);','read_u32(&mem, at, area::USER_BASE), at as u32);')
 if n=='state':
  s=s.replace('Offset of the current EL1 bank relative to the JIT state.', 'Wasm address of the active EL1 bank minus the table displacement.').replace('Offset of the current EL0 bank,','Wasm base of the active EL0 bank,')
 if n=='translate':
  s=s.replace('byte offset of the software TLB entry for the address in\n/// local `va` within a table: [`area::tlb_slot`] times 16.', 'bank address plus [`area::tlb_slot`] times 16. The table\n/// displacement is an immediate in the load. Fold the state address\n/// into the bank when binding it, once for all memory operations.')
  s=s.replace('    f.local_get(0);\n    let offset = if el == 1 { area::KERNEL_BASE','    let offset = if el == 1 { area::KERNEL_BASE').replace('f.local_get(0).i32_load(offset).op(op::I32_ADD);\n}', 'f.local_get(0).i32_load(offset);\n}')
  s=s.replace('e = state + area::tlb_slot','e = bank + area::tlb_slot')
 (src/(n+'.rs')).write_text(s)
