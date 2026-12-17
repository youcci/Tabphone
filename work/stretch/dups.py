from pathlib import Path
p=Path('Vetro/crates/vetro-machine/src/panel.rs')
s=p.read_text().replace('pub fn take() -> *const u8 {','''/// While the browser is still displaying the preceding direct surface,
/// an identical refresh need not transfer pixels or reset interpolation.
pub fn take(coalesce: bool) -> *const u8 {''').replace('    let packet = std::mem::take(&mut q.pending);','''    // Ignore only the command and swap/surface IDs. Compare the entire
    // layout and payload, including row padding. The preceding packet
    // remains immutable and live even when the caller skips this one.
    if coalesce && q.reading.len() == q.pending.len() && q.reading[12..] == q.pending[12..] {
        q.pending.clear();
        return std::ptr::null();
    }
    let packet = std::mem::take(&mut q.pending);''')
p.write_text(s)
p=Path('Vetro/crates/vetro-wasm/src/lib.rs')
s=p.read_text().replace('fn vetro_swap_take() -> *const u8 {\n    vetro_machine::panel::take()','fn vetro_swap_take(coalesce: u32) -> *const u8 {\n    vetro_machine::panel::take(coalesce != 0)')
p.write_text(s)
p=Path('app/swap.mjs')
s=p.read_text().replace('readSwap(wasm,panel){','readSwap(wasm,panel,coalesce=false){').replace('wasm.vetro_swap_take()', 'wasm.vetro_swap_take(+coalesce)')
p.write_text(s)
p=Path('app/worker.mjs')
s=p.read_text().replace('let paused=false, socket', 'let duplicateUntil=0;\nlet paused=false, socket').replace("  if(message.type==='frame')message.rebase=motion.swap(message);","""  if(message.type==='frame'){
    // A real refresh always wins on reconnect or fallback. Limit the
    // lifetime of any unconfirmed layer state even on a static screen.
    duplicateUntil=message.command==='SwapEnd'?performance.now()+1000:0;
    message.rebase=motion.swap(message);
  }else if(message.type==='power')duplicateUntil=0;""").replace('readSwap(swaps,panel);','readSwap(swaps,panel,performance.now()<duplicateUntil);').replace('    motion.reset();\n    direct=', '    motion.reset();\n    duplicateUntil=0;\n    direct=')
p.write_text(s)
