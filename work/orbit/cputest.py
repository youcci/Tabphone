from pathlib import Path
src=Path('orbit/cputests.rs').read_text()
i=src.index('#[test]\nfn irq_mascherati')
src=src[:i]+'''#[test]
fn plain_register_steps_distinguish_branches_and_fallthrough() {
    let mut m = M::new();
    m.cpu.sys.tcr_el1 = (1 << 37) | (1 << 38);
    let pc = 0x5a00_0000_4000_0100;
    m.cpu.pc = pc;
    m.cpu.x[1] = 0;
    // CB[N]Z has identical offsets for a taken branch and fallthrough.
    assert_eq!(m.cpu.exec_plain(&mut m.bus, 0xb5000021), Some(SysEvent::Executed));
    assert_eq!(m.cpu.pc, pc + 4);
    assert_eq!(m.cpu.exec_plain(&mut m.bus, 0xb4000021), Some(SysEvent::Executed));
    assert_eq!(m.cpu.pc, RAM + 0x108);
    // BLR X30 must read the tagged target before replacing the link.
    m.cpu.x[30] = 0x42ff_ffff_8123_4000;
    assert_eq!(m.cpu.exec_plain(&mut m.bus, 0xd63f03c0), Some(SysEvent::Executed));
    assert_eq!(m.cpu.pc, 0xffff_ffff_8123_4000);
    assert_eq!(m.cpu.x[30], RAM + 0x10c);
    // A non-plain instruction still belongs to the system interpreter.
    let before = m.cpu.clone();
    assert_eq!(m.cpu.exec_plain(&mut m.bus, 0xd503207f), None); // WFI
    assert_eq!(m.cpu, before);
}

'''+src[i:]
Path('Vetro/crates/vetro-cpu/src/sys/tests.rs').write_text(src)
