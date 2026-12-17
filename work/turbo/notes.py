from pathlib import Path
import shutil,re,hashlib
out=Path('../outputs')
def src(p):return Path('turbo',p)
report=src('report.md').read_text().strip()
details=src('details.md').read_text().strip().replace('REPORT',report)
details=details.replace('The queue reader decoded','The queue reader could decode')
details=details.replace('The first run recorded','The first run recorded')
for f in ['README.md','vgpu/performance.md']:
 p=Path(f)
 original=src('orig')/p.name
 if not original.exists():shutil.copyfile(p,original)
 s=original.read_text().replace('#final-standalone-build','#browser-performance-with-experimental-metal')
 s=s.replace('Cold boot uses a slower virtual clock while services start. At the first user input Tabphone stops the cores, switches to the interactive rate, restarts them and delivers queued events in order.', 'Multicore Experimental Metal starts the guest graphics check at the interactive clock rate and keeps the workers running. Other system boots use a slower virtual clock while services start. At the first user input those sessions stop the cores, switch to the interactive rate, restart the workers and deliver queued events in order.')
 more=''
 if f!='README.md':
  more='\n\n[Timed Home](Tabphone-Timed-Home.png) · [Clock](Tabphone-Timed-Clock.png) · [Stopwatch](Tabphone-Timed-Stopwatch.png) · [Settings](Tabphone-Timed-Settings.png) · [Control Center](Tabphone-Timed-ControlCenter.png) · [Selected test events](Tabphone-Timed-run.txt)'
 s=s.replace('### Final standalone build',details+more+'\n\n### Previous standalone build')
 s=s.replace('Verified on the delivered page','Verified on the previous page')
 p.write_text(s)
for name,j in [('home','Home'),('clock','Clock'),('stopwatch','Stopwatch'),('settings','Settings'),('panel','ControlCenter')]:
 shutil.copyfile(src('repeat/'+name+'.png'),out/('Tabphone-Timed-'+j+'.png'))
log=['Timed full-resolution Chromium cold boots with Experimental Metal',
     'Tabphone.html SHA-256 '+hashlib.sha256(src('repeat/Tabphone.html').read_bytes()).hexdigest(),
     'All times are in seconds. FOUND reports elapsed time to a matching screenshot and total elapsed time since Start.',
     'The first run attempted to close Control Center with a tap. The second used the Home button.']
for folder in ['fast','repeat']:
 log.extend(['','Run '+('1' if folder=='fast' else '2'),''])
 for s in src(folder+'/cold.log').read_text().splitlines():
  if 'guest breakpoint' in s:log.append('Guest breakpoint in chronod. The boot continued.')
  if re.match(r'^(Cold launchd|WAKE|SWIPE|FOUND|START|Inputs unchanged|Error: Timeout|\[GPU\] (reused stages|QuartzCore glass executed|Metal display copied|WebGPU completed [1-9]\d{3} Metal ops))',s):log.append(s)
(out/'Tabphone-Timed-run.txt').write_text('\n'.join(log)+'\n')
