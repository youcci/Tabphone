from pathlib import Path
import shutil
f=Path('Vetro/crates/vetro-machine/src/machine/parallel.rs')
backup=Path('perf/parallel.rs')
if not backup.exists():shutil.copyfile(f,backup)
s=backup.read_text().replace('    share: Arc<vetro_jit::CodeShare>,','''    share: Arc<vetro_jit::CodeShare>,
    // Region starts only. Every Worker compiles from current guest RAM.
    hints: Arc<[(u64, u8)]>,''').replace('            j.set_share(Some(self.share.clone()));','''            j.seed_hot(&self.hints);
            j.set_share(Some(self.share.clone()));''').replace('        let others: Vec<Core> = (1..n as usize)','''        let hints: Arc<[(u64, u8)]> = self.hot_seed.iter().chain(&self.hot_carry)
            .copied().take(131072).collect();
        let others: Vec<Core> = (1..n as usize)''').replace('                share: share.clone(),','                share: share.clone(),\n                hints: hints.clone(),')
f.write_text(s)
f=Path('app/checkpoint.mjs')
s=Path('perf/previous/checkpoint.mjs').read_text()
s=s.replace('const headSize=4096','const hintLimit=9*131072;\nconst headSize=4096')
s=s.replace('  const header=new Uint8Array(headSize);','''  // Only PC and translation flags, never compiled code or addresses in
  // the browser. The JIT reads the guest instructions anew on first use.
  const hot=vm.jitHot?.();
  const hints=hot && hot.length%9===0 ? Math.min(hintLimit, hot.length) : 0;
  if(hints)parts.push(hot.subarray(0,hints));
  const header=new Uint8Array(headSize);''').replace("version:'TAB2',bytes,counts,config","version:'TAB2',bytes,counts,hints,config").replace('export function restoreVM(vm,disks,files,file,read){','export function restoreVM(vm,disks,files,file,read,onHints){').replace('const {bytes,counts,base,version,config}=header;', 'const {bytes,counts,hints=0,base,version,config}=header;').replace("  if(version!=='TAB2'||!Number.isSafeInteger(bytes)", "  if(!Number.isSafeInteger(hints)||hints<0||hints>hintLimit||hints%9||\n    version!=='TAB2'||!Number.isSafeInteger(bytes)").replace('*stride!==file.size','*stride+hints!==file.size').replace('  });\n  return config;', '''  });
  if(hints&&onHints)onHints(read(file.slice(at,at+hints)));
  return config;''')
f.write_text(s)
f=Path('app/worker.mjs')
s=Path('perf/previous/worker.mjs').read_text().replace('  if(data.resume && mode', '  let hot;\n  if(data.resume && mode').replace('files,data.resume,read);','files,data.resume,read,bytes=>{hot=bytes;});').replace('  if(saved){\n    // Give services','  if(hot)machine.jitSeed(hot);\n  if(saved){\n    // Give services')
f.write_text(s)
