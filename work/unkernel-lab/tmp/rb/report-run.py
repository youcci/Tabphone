from pathlib import Path
import json,re,hashlib,sys,subprocess
label=sys.argv[1]
site=Path('tmp/rbp'+(sys.argv[2] if len(sys.argv)>2 else label)+'-site')
root=Path('tmp/next-'+label)
log=root.with_suffix('.log').read_text(errors='replace')
success=(root/'times.json').is_file()
d=json.loads((root/('times.json' if success else 'failure.json')).read_text())
r,=json.loads(subprocess.check_output(['python3','tmp/rb/summary-latest.py',label]))
r['harnessFailed']=not success
r['test']={k:d.get(k) for k in ('browser','guestVersion','engine','jitBudget','systemCPUs','clockDivisor','ramMiB','profile','renderBox','rbAir','rbIcons','scalarVerified','staticExport','inputsUnchanged')}
r['test']['trace']=r['uniqueRequests']>0
r['sha256']={k:hashlib.sha256((site/k).read_bytes()).hexdigest() for k in ['worker.js','compiler','ikernel-system','unkernel-system']}
assert all(h==d['hashes'][k] for k,h in r['sha256'].items() if k!='worker.js')
r['verifiedAtHome']=sorted(set(re.findall(r'glass_[a-z0-9_]+',' '.join(l for l in log.splitlines() if l.startswith('Home verified ')))))
r['uniqueRequestsThroughHome']=len({l for l in log.split('Home verified ')[0].splitlines() if l.startswith('RBTRACE ')}) if r['homeVerified'] else None
r['appChecksMs']={k:d[k] for k in ['clockMs','stopwatchMs','returnMs','warmClock1Ms','warmClock2Ms','warmClock3Ms','settingsMs','panelMs','dismissMs','settingsHomeMs','warmClock4Ms','warmSettings1Ms','backHome1Ms'] if k in d}
r['qualification']='The trace counts distinct configurations. Matches compare shader names, stage constants, links, state and all traced attachment settings against the lab cases. They cannot establish successful draw counts. The vertex_only label denotes a draw without a fragment shader. Program names include the startup self-test. The verifiedAtHome list comes from live glass at the Home Screen. Traced timings are diagnostic.'
if r['test']['trace']:
 a=json.loads(Path('tmp/rb/coverage-'+label+'.json').read_text())
 assert a['trace']['matched']==r['fullTraceMatches'] and a['trace']['observed']==r['uniqueRequests']
 r['testedTrace']=a['trace']
assert not any(k in json.dumps(r) for k in ('/Users/','/var/folders','http://','rootfs.img','data.img'))
Path('tmp/rb/boot-'+label+'.json').write_text(json.dumps(r,indent=2)+'\n')
print({k:r[k] for k in ('harnessFailed','fullTraceMatches','uniqueRequests','verifiedAtHome','uniqueRequestsThroughHome','appChecksMs','rejectedPairs','rejectedBuffers','wallpaperExitsSignal9')})
