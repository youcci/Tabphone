from pathlib import Path
import json,sys,subprocess,re,hashlib,zipfile
slug=sys.argv[1]
src=Path('tmp/visit-'+slug)
ts=json.loads((src/'times.json').read_text())
p=json.loads(subprocess.check_output(['node','report.mjs',str(src)]))
out=Path('../../outputs')
z=out/'Tabphone-website-color.zip'
site=Path('tmp/vis-color')
x=(Path('tmp/vis-color-x86-'+slug+'.log')).read_text()
assert 'Panel opened and 18 guest glass readbacks verified' in x and 'No external requests or modified inputs.' in x
assert ts['inputsUnchanged'] and ts['visitor'] and ts['wallpaper'] and ts['engine']=='stock'
assert ts['clockDivisor']==1 and ts['resumeToStopwatchMs']>ts['resumePanelMs']
assert len(p['warmClock']['samples'])==4 and len(p['swipeHome']['samples'])==7
assert len(ts['hashes'])==8
with zipfile.ZipFile(z) as f:
 for name,digest in ts['hashes'].items():
  assert hashlib.sha256(f.read(name)).hexdigest()==digest
a={'run':{k:v for k,v in ts.items() if k not in ('framesMs','inputMs')},'summary':p,
   'package':{'filename':z.name,'bytes':z.stat().st_size,'sha256':hashlib.sha256(z.read_bytes()).hexdigest()},
   'x86_64':{'browser':re.search("browser: '([0-9.]+)'",x)[1],'hardwareWebGPU':True,'environment':'macOS, renderer architecture verified as X86-64 (translated) under Rosetta','glassReadbacks':18,'panel':True,'fullBootTested':False,'externalRequests':0,'inputMetadataUnchanged':True}}
text=json.dumps(a,indent=2,ensure_ascii=False)+'\n'
assert not any(x in text for x in ('http:', '/var/', '/Users/', '.img'))
(out/'Tabphone-website-color-timings.json').write_text(text)
for k in ('fullHomeSeconds','clockMs','saveMs','resumePanelMs','resumeToStopwatchMs','warmClock','swipeHome','afterClockTap'):print(k,p[k])
print('settings',ts['settingsMs'],ts['warmSettings1Ms'],'all updates',p['display'],p['bestFiveSeconds'])
print('package',a['package'])
