from pathlib import Path
src=Path('relay/base/translate.rs').read_text()
s=src.replace('/// argument registers as Wasm parameters.', '/// ARM64 registers as Wasm parameters.').replace('const CARRIED: u32 = 2;', '''const CARRIED: [u32; NARGS] = [GUEST_ARGS];

// Parameters precede locals in Wasm. Keep the bitmaps and state offsets
// in architectural register order, and permute only the local numbers.
// This is also the numbering for the modes without register arguments.
const X_LOCALS: [u32; 32] = {
    let mut slots = [0; 32];
    let mut i = 0;
    while i < CARRIED.len() {
        let reg = CARRIED[i] as usize;
        assert!(slots[reg] == 0);
        slots[reg] = L_X + i as u32;
        i += 1;
    }
    let mut reg = 0;
    while reg < slots.len() {
        if slots[reg] == 0 {
            slots[reg] = L_X + i as u32;
            i += 1;
        }
        reg += 1;
    }
    slots
};
fn gpr_local(reg: u32) -> u32 {
    X_LOCALS[reg as usize]
}''')
s=s.replace('CARRIED as usize','CARRIED.len()').replace('for r in 0..CARRIED {','for r in CARRIED {')
s=s.replace('let args = if carry { CARRIED } else { 0 };','''let args: &[u32] = if carry { &CARRIED } else { &[] };
    let carried = args.iter().fold(0u64, |mask, &r| mask | (1 << r));''')
s=s.replace('!((1u64 << args) - 1)','!carried').replace('for r in 0..args {','for &r in args {')
s=s.replace('for r in args..=B_SP {','for r in 0..=B_SP {').replace('let load = (t.read | (all & !flags)) & !t.defined;', 'let load = (t.read | (all & !flags)) & !t.defined & !carried;')
s=s.replace('(32 - args, ValType::I64)','(32 - args.len() as u32, ValType::I64)')
s=s.replace('L_X + r as u32)', 'gpr_local(r as u32))').replace('L_X + r)', 'gpr_local(r))')
for name,regs in [('link',[0,1,30]),('stacklink',[0,1,30,31]),('link8',[0,1,30,31,8]),('pairlink',[0,30]),('wide',[0,1,30,31,8,9,19,20])]:
 Path('relay/'+name+'.rs').write_text(s.replace('NARGS',str(len(regs))).replace('GUEST_ARGS',', '.join(map(str,regs))))
