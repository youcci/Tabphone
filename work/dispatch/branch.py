from pathlib import Path
exec(Path('chron/stats.py').read_text().split("a=s.index('    fn aligned_hit")[0])
p.write_text(s)
p=src/'sys.rs'
s=p.read_text()
a=s.index('        let at=self.cache.at;')
b=s.index('\n    }',a)
keys='jit_steps runs resolves calls blocks modules reused invalidated_pages faults svcs stops epochs tlb_fills host_lds host_sts epochs_tlbi epochs_code base_switches tlbi_partial jc_probes regime_probes evictions resolve_hits lookups look_new look_cold look_wait look_one jc_evicts front_hits adopted'.split()
assert len(keys)==31
s=s[:a]+'        let g=&self.cache.stats;\n        ['+','.join('g.'+k for k in keys)+',0]'+s[b:]
p.write_text(s)
Path('dispatch/keys.txt').write_text(' '.join(keys+['total']))
