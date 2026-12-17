from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src/machine.rs')
m=src.read_text()
Path('perf/machine.rs').write_text(m)
m=m.replace('self.jit.as_ref().map(|j| j.stats())','self.jit.as_ref().or_else(||self.par.as_ref()?.jit.as_ref()).map(|j| j.stats())').replace('self.jit.as_ref().and_then(|j| j.profile())','self.jit.as_ref().or_else(||self.par.as_ref()?.jit.as_ref()).and_then(|j| j.profile())').replace('self.jit.as_mut().and_then(|j| j.path_report(n, hot))','self.jit.as_mut().or_else(||self.par.as_mut()?.jit.as_mut()).and_then(|j| j.path_report(n, hot))')
src.write_text(m)
