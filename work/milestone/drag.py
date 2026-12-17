from pathlib import Path
src=Path('Vetro/crates')
p=src/'vetro-jit/src/sys.rs'
s=p.read_text().replace('pub const CA_WRITE:','pub const CA_TRANSFORM: u64 = 0x1842e3a94;\npub const CA_WRITE:').replace('        CA_WRITE\n', '        CA_TRANSFORM | CA_WRITE\n')
assert s.count('CA_TRANSFORM')==2
p.write_text(s)
p=src/'vetro-machine/src/panel.rs';s=p.read_text().replace('CA_DETACH, CA_WRITE','CA_DETACH, CA_TRANSFORM, CA_WRITE').replace('CA_DETACH | CA_WRITE','CA_DETACH | CA_TRANSFORM | CA_WRITE');p.write_text(s)
p=src/'vetro-machine/src/panel_motion.rs';s=p.read_text().replace('CA_DETACH, CA_WRITE','CA_DETACH, CA_TRANSFORM, CA_WRITE').replace('        CA_WRITE => 0x','        CA_TRANSFORM => 0x0e7adb9cb8a47de7,\n        CA_WRITE => 0x')
a=s.index('                let scale = number(&matrix')
b=s.index('                e[4] = scale;',a)
t=s[a:b].replace('number(&matrix','number(matrix')
s=s[:a]+'''                let scale = uniform_scale(&matrix)?;
'''+s[b:]
a=s.index('fn observe(')
s=s[:a]+'''fn uniform_scale(matrix:&[u8;128])->Option<f64>{
'''+t+'''    scale.is_finite().then_some(scale)
}
''' + s[a:]
s=s.replace('        e[0] = 1.0;','''        if pc==CA_TRANSFORM {
            // CALayer.setTransform receives a pointer to a by-value
            // matrix. Only pair uniform scales with current model bounds.
            let matrix=block::<128>(bus,&regs,modifier)?;
            let scale=uniform_scale(&matrix)?;
            if !(0.05..1.0).contains(&scale){return None;}
            e[0]=4.0;
            e[2]=scale;
        }else{e[0] = 1.0;}''')
s=s.replace('// [kind, address space, modifier, layer/key, x, y, w, h].','// [kind, address space, modifier or scale, layer/key, x, y, w, h].')
p.write_text(s)
