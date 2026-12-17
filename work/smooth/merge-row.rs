    // The guest merges the second field into the first in-place. Only
    // intercept this caller, width and FP environment. Leave the final
    // iteration on ARM to set the temporary registers, stack and NZCV.
    fn merge_row(
        &mut self,
        cpu: &mut Cpu,
        bus: &mut MmuBus<impl SysPhys>,
        regs: &TranslationRegs,
    ) -> Option<()> {
        let [dst, first, src, count, param] = cpu.x[..5].try_into().ok()?;
        if !(8..=256).contains(&count)
            || dst != first
            || (dst | src | param) & 3 != 0
            || [dst, src, param, cpu.sp].into_iter().any(|a| a >= (1 << 48) - 1024)
            || cpu.x[30] != 0x1845b48dc
            || cpu.x[8..10] != [0xffff8000, 0x7fff]
            || cpu.fpcr != 0
            || cpu.fpsr & 0x1b != 0x1b
            || cpu.v[..8] != [0x2008, 0x2008200820082008, 0x3800, 0xb800, 0x3c00, 0, 0x57f0, 0x57f057f057f057f0]
            || cpu.v[16..19] != [0, 0xd800d800, 0x57f057f0]
            || !self.qualified(bus, regs, QC_MERGE)
        {
            return None;
        }
        let n = count as usize - 1;
        let img = Image { base: dst, pitch: 4 * n as u64, width: n, height: 1 };
        destination(bus, regs, &img, &mut self.writes, 4)?;
        let scratch = bus.translate(regs, cpu.sp + 14, AccessReq { access: Access::Write, el: 0, aligned: false }).ok()?;
        if bus.phys.is_watched(scratch >> 12)
            || bus.phys.write_trapped(scratch >> 12)
            || !bus.phys.ram_prepare(scratch, 2)
        {
            return None;
        }
        // Check physical ranges, including aliases through distinct guest
        // addresses. No write can change the other input or the width.
        let mut load = |mut addr: u64, mut out: &mut [u8], in_place: bool| -> Option<()> {
            let mut part = 0;
            while !out.is_empty() {
                let len = out.len().min(4096 - (addr as usize & 4095));
                let pa = bus.translate(regs, addr, AccessReq { access: Access::Read, el: 0, aligned: false }).ok()?;
                let end = pa + len as u64;
                if pa < scratch + 2 && scratch < end
                    || in_place && self.writes.get(part).is_some_and(|w| w.0 != pa)
                    || self.writes.iter().enumerate().any(|(i, &(p, l))| {
                        (!in_place || i != part) && pa < p + l as u64 && p < end
                    })
                    || !bus.read_phys_ram(pa, &mut out[..len])
                {
                    return None;
                }
                addr += len as u64;
                out = &mut out[len..];
                part += 1;
            }
            Some(())
        };
        let mut width = [0; 4];
        load(param, &mut width, false)?;
        if width != 12f32.to_le_bytes() {
            return None;
        }
        self.pair.resize(count as usize * 4, 0);
        self.rows.resize(count as usize * 4, 0);
        load(dst, &mut self.pair, true)?;
        load(src, &mut self.rows, false)?;
        let mut tmp = [0; 2];
        read(bus, regs, cpu.sp + 14, &mut tmp)?;

        let (table, gpu) = merge_table();
        let mut flags = cpu.fpsr;
        for i in (0..n * 4).step_by(4) {
            let pixel = crate::merge::pixel(table, word(&self.pair, i), word(&self.rows, i), &mut flags);
            self.pair[i..i+4].copy_from_slice(&pixel.to_le_bytes());
        }
        self.commit(bus);
        cpu.fpsr = flags;
        for ptr in &mut cpu.x[..3] {
            *ptr += n as u64 * 4;
        }
        cpu.x[3] = 1;
        if *gpu { &MERGE_GPU } else { &MERGE_LOCAL }.fetch_add(n as u32, Ordering::Relaxed);
        LOCAL.fetch_add(1, Ordering::Relaxed);
        Some(())
    }

