    // FEAT_LSE extension for this single-vCPU machine. All variants execute as
    // one interpreter step. No other virtual CPU runs between the read and CAS.
    fn lse<M: Memory>(&mut self, w: u32, mem: &mut M) -> Result<(), Exception> {
        use crate::bits::sext;
        let rs = (w >> 16 & 31) as u8;
        let rn = (w >> 5 & 31) as u8;
        let rt = (w & 31) as u8;
        let pair = w & 0xbfa0_7c00 == 0x0820_7c00;
        let cas = w & 0x3fa0_7c00 == 0x08a0_7c00;
        let op = w >> 12 & 15;
        let rmw = w & 0x3f20_0c00 == 0x3820_0000 && op <= 8;
        if !(pair || cas || rmw) || (pair && (rs | rt) & 1 != 0) {
            return Err(Exception::Undefined(w));
        }
        let size = (w >> 30) + if pair { 2 } else { 0 };
        let bits = 8 << size;
        let n = (1usize << size) * if pair { 2 } else { 1 };
        let mask = ones(bits);
        self.check_sp_alignment(rn)?;
        let addr = self.xsp(rn);
        check_aligned(addr, n as u64)?;
        loop {
            let old = read_uint(mem, addr, n)?;
            let a = old as u64;
            let b = self.xr(rs) & mask;
            let operand = |r: u8| {
                let lo = u128::from(self.xr(r) & mask);
                if pair { lo | (u128::from(self.xr(r + 1) & mask) << bits) } else { lo }
            };
            let new = if cas || pair {
                if old == operand(rs) { operand(rt) } else { old }
            } else {
                u128::from(match op {
                    0 => a.wrapping_add(b),
                    1 => a & !b,
                    2 => a ^ b,
                    3 => a | b,
                    4 => if sext(a, bits) > sext(b, bits) { a } else { b },
                    5 => if sext(a, bits) < sext(b, bits) { a } else { b },
                    6 => a.max(b),
                    7 => a.min(b),
                    _ => b,
                })
            };
            if mem.cmpxchg(addr, &old.to_le_bytes()[..n], &new.to_le_bytes()[..n])? {
                self.set_x(if rmw { rt } else { rs }, a & mask);
                if pair { self.set_x(rs + 1, (old >> bits) as u64); }
                return Ok(());
            }
        }
    }

