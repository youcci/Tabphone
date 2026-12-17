from pathlib import Path
import shutil
root = Path("evolve/edge-variant")
root.mkdir(exist_ok=True)
for path in ('Vetro','metal-bridge','virtual-metal'):
    if not (root/path).exists():(root/path).symlink_to(Path(path).resolve())
shutil.copy2('Open Tabphone.command',root)
shutil.copytree('app',root/'app',dirs_exist_ok=True)
p=root/'app/metal-pipeline.mjs'
s=p.read_text().replace('}catch(e){set(result,68,1);cmd.log(\'Pipeline rejected: \'+label+', '''}catch(e){
    if(label.startsWith('fixed_vert')){
      for(const field of [64,72]){
        const rows=[];
        for(let i=0;i<Math.min(128,u32(v,field+4));i++){
          const base=u32(v,field)+40*i;
          if(base+40<=v.byteLength)rows.push([u32(v,base),u32(v,base+4),u32(v,base+8)].join(','));
        }
        cmd.log('META '+field+' '+rows.join(' '));
      }
    }
    set(result,68,1);cmd.log('Pipeline rejected: '+label+''')
assert 'META ' in s
p.write_text(s)
src=Path('evolve/newest.mjs').read_text().replace('evolve/final-', 'evolve/edge-boot-').replace('evolve/finish.done','evolve/edge-boot.done')
src=src.replace('console.error((await page.innerText(\'#log\')).slice(-1800))',"""console.error((await page.innerText('#log')).split('\\n').filter(l=>l.includes('[GPU]')||l.includes('abort_with')).slice(-30).join('\\n'))""")
Path('evolve/edge-boot.mjs').write_text(src)
Path('evolve/edge-boot.sh').write_text(Path('evolve/newest.sh').read_text().replace('../outputs/','./evolve/edge-variant/').replace('evolve/newest','evolve/edge-boot').replace('OBSERVE=155','OBSERVE=172'))
