from src import *
hook(dict(**items,QC_OUT=0x1845afc8c,PACK_OUT=0x247a1edac))
p=src/'vetro-machine/src/blend.rs'
s=Path('render/mix.rs').read_text()
s=s.replace('        self.commit(bus);','')
s=s.replace('    if cpu.pc != entry + 4', '''    if matches!(entry,0x1845afc8c|0x247a1edac){
        PENDING.with(|q|{
          let Some((id,ret,ttbr,sp,fpsr,outs,want))=q.borrow_mut().take() else{return;};
          if ret!=entry||ttbr!=cpu.sys.ttbr0_el1||sp!=cpu.sp{return;}
          let mut actual=vec![0u8;want.len()];
          let mut off=0;
          for (pa,len) in outs{
            if !bus.phys.ram_read(pa,&mut actual[off..off+len]){return;}
            off+=len;
          }
          let k=id*4;
          CHECKS[k].fetch_add(1,Ordering::Relaxed);
          CHECKS[k+1].fetch_add(want.len() as u32,Ordering::Relaxed);
          if actual!=want{CHECKS[k+2].fetch_add(1,Ordering::Relaxed);}
          if cpu.fpsr!=fpsr{CHECKS[k+3].fetch_add(1,Ordering::Relaxed);}
        });
        return;
    }
    if cpu.pc != entry + 4''')
s=s.replace('        cpu.fpsr |= status;', '''        let idx=['''+','.join(map(str,items.values()))+'''].iter().position(|&x|x==entry);
        let sample=idx.is_some_and(|id|{
            let k=SEEN[id].fetch_add(1,Ordering::Relaxed);
            k<40 || k%128==0
        });
        SCRATCH.with(|s|{
          let v=s.borrow();
          if sample{
            let n:usize=v.writes.iter().map(|t|t.1).sum();
            PENDING.with(|q|*q.borrow_mut()=Some((idx.unwrap(),cpu.x[30],cpu.sys.ttbr0_el1,cpu.sp,cpu.fpsr|status,v.writes.clone(),v.pair[..n].to_vec())));
          }else{
            v.commit(bus);
          }
        });
        if sample{return;}
        cpu.fpsr |= status;''')
p.write_text(s+'''
thread_local!{static PENDING:RefCell<Option<(usize,u64,u64,u64,u32,Vec<(u64,usize)>,Vec<u8>)>>=RefCell::new(None);}
static CHECKS:[AtomicU32;28]=[const{AtomicU32::new(0)};28];
static SEEN:[AtomicU32;7]=[const{AtomicU32::new(0)};7];
#[unsafe(no_mangle)]
pub extern "C" fn vetro_check_pixels(n:usize)->u32{if n>=28{SEEN[n-28].load(Ordering::Relaxed)}else{CHECKS[n].load(Ordering::Relaxed)}}
''')
p=Path('app/worker.mjs')
p.write_text(Path('render/newworker').read_text().replace('      lastCounts=c;',"""      console.log('CHECK',Array.from({length:35},(_,i)=>swaps.vetro_check_pixels(i)).join(','));
      lastCounts=c;"""))
