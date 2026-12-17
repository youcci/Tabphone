from pathlib import Path
src=Path('capture/prev')
out=Path('Vetro/crates/vetro-machine/src')
s=(src/'blend.rs').read_text().replace('let qc = self.process(op, n, d.width);','''// Single-row QuartzCore source-over call on 24B156. Snapshot
        // samples now, before either CPU or GPU replaces the foreground.
        if op == OVER && cpu.x[30] == 0x1845b07b0 && d.height == 1 && (8..=256).contains(&d.width) {
            crate::backdrop::observe(&self.writes, &self.pair);
        }
        let qc = self.process(op, n, d.width);''')
(out/'blend.rs').write_text(s)
(out/'lib.rs').write_text((src/'machine-lib.rs').read_text().replace('pub mod android;', '''pub mod android;
#[cfg(any(test, target_arch = "wasm32"))]
pub mod backdrop;'''))
s=(src/'panel.rs').read_text().replace('#[derive(Clone, Copy)]\nstruct Request {','struct Request {\n    capture: crate::backdrop::Capture,').replace('crate::panel_motion::reset();','crate::backdrop::enable(false);\n        crate::panel_motion::reset();')
s=s.replace('Some(Request {','Some(Request {\n                capture: crate::backdrop::take(),')
s=s.replace('    mut addr: u64,','''    addr: u64,
    out: &mut [u8],
) -> Option<()> {
    read_mapped(bus, regs, addr, out, |_,_| {})
}

fn read_mapped(
    bus: &mut impl SysBus,
    regs: &TranslationRegs,
    mut addr: u64,''').replace('mut out: &mut [u8],','mut out: &mut [u8],\n    mut mapped: impl FnMut(u64,usize),').replace('    while !out.is_empty() {','    let total = out.len();\n    while !out.is_empty() {').replace('        out = &mut out[n..];','        mapped(pa,total-out.len());\n        out = &mut out[n..];')
s=s.replace('    let valid = read(bus, regs, base, &mut packet[HEADER..]).is_some()', '''    // Resolve only against the exact page translations used to read
    // this frame. Exclude ambiguous aliases, row padding and other images.
    let collect = request.capture.active() && half==0 && base & 4095 == 0;
    let mut pages = std::collections::HashMap::new();
    let valid = read_mapped(bus, regs, base, &mut packet[HEADER..],|pa,offset|{
        if collect {
            pages.entry(pa >> 12).and_modify(|v| *v=usize::MAX).or_insert(offset);
        }
    }).is_some()''')
s=s.replace('        && meta == check;', '''        && meta == check;
    if valid && collect && let Some(field) = request.capture.resolve(&pages, &packet[HEADER..], w as usize, h as usize, stride as usize) {
        // Bit 8 of the command flags a tightly packed optional 8x8 grid.
        // Leave the original stride and pixel count untouched.
        packet[1]=1;
        packet.extend_from_slice(&field);
    }''')
(out/'panel.rs').write_text(s)
w=out/'../../vetro-wasm/src/lib.rs'
w.write_text((src/'wasm-lib.rs').read_text().replace('pub extern "C" fn vetro_swap_enable', '''pub extern "C" fn vetro_backdrop_enable(enabled: u32) {
    vetro_machine::backdrop::enable(enabled != 0);
}

#[cfg(target_arch = "wasm32")]
#[unsafe(no_mangle)]
pub extern "C" fn vetro_swap_enable'''))
