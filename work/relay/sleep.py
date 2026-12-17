from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src/machine/parallel.rs')
s=src.read_text()
a='slot.wake.wait_timeout(g, if main { MAIN_NAP } else { Duration::from_millis(20) })'
b='slot.wake.wait_timeout(g, Duration::from_millis(20))'
c='slot.wake.wait_timeout(g, if main { MAIN_WAIT } else { Duration::from_millis(20) })'
for k,form in zip(['interrupt','horizon','poweroff'],[a,b,c]):
 assert s.count(form)==1
 s=s.replace(form,'measure_'+k+'(&slot.wake,g,main)' if k!='horizon' else 'measure_horizon(&slot.wake,g)')
 args=',main:bool' if k!='horizon' else ''
 s+="""
#[inline(never)]
fn measure_"""+k+"""(wake:&std::sync::Condvar,g:std::sync::MutexGuard<'_,()>"""+args+"""){
 let _= """+form.replace('slot.wake.','wake.')+""";
}
"""
(Path('relay/trace')/src).write_text(s)
q=Path('relay/profile.mjs').read_text().replace('relay/profile','relay/wait')
Path('relay/wait.mjs').write_text(q)
