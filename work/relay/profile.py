from pathlib import Path
src=Path('relay/trace')
for f in ['Vetro/crates/vetro-machine/src/machine/parallel.rs','Vetro/web/node/core-worker.mjs','Vetro/web/node/vetro.mjs','Vetro/web/node/jit-engine.mjs','app/display.mjs','app/worker.mjs']:
 (src/f).write_bytes(Path(f).read_bytes())
f='Vetro/crates/vetro-jit/src/translate.rs'
s=Path(f).read_text().replace('        if names {\n            let el =', '        {\n            let el =')
if s==Path(f).read_text():
 a=s.index('m.name_func(idx, &format!("r{el}')
 z=s.rindex('if names {',0,a)
 s=s[:z]+s[z:].replace('if names {','{',1)
assert s!=Path(f).read_text()
(src/f).write_text(s)
q=Path('stretch/profile.mjs').read_text()
h=Path('relay/qa.mjs').read_text()
code=q[q.index('  const log=console.log;'):q.index('  const requests=[];')].replace('interval:550','interval:710').replace('15800','17600').replace("log('PROFILE',targets.length);","log('PROFILE',targets.length);assert.equal(targets.length,4);").replace("   await rpc(s,'Profiler.start');","   await rpc(s,'Profiler.start');log('BEGIN',i,performance.now());").replace("   const {profile}=await rpc(s,'Profiler.stop');","   log('END',i,performance.now());const {profile}=await rpc(s,'Profiler.stop');")
h=h.replace('  const requests=[];',code+'  const requests=[];')
h=h.replace('      await page.mouse.click','      const profileTask=profileCores();\n      await new Promise(r=>setTimeout(r,350));\n      console.log("TAP",performance.now());\n      await page.mouse.click').replace("      await page.click('[data-key=", "      console.log('SWIPE',performance.now());\n      await page.click('[data-key=").replace("const closed=await wait('home');","const closed=await wait('home');\n      console.log('HOME',performance.now());\n      await profileTask;")
h=h.replace("  const file=arg=>'stretch/'+name+'-'+arg;", "  let trial=0; const file=arg=>'relay/profile'+trial+'-'+arg;").replace("const profileTask=profileCores();","trial++;const profileTask=profileCores();")
Path('relay/profile.mjs').write_text(h)
