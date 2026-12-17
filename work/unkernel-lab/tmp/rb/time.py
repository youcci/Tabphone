from pathlib import Path
import json,re,hashlib,sys,subprocess
out=Path('../../outputs')
def read(p):return json.loads(Path(p).read_text())
ref=read(out/'Tabphone-fold16.json')
def summarize(d,m):
 t=d['options']
 x=d['measurement']
 y=d['timing']
 z=m['groups'][0]
 r=m['runs'][0]
 assert r['afterDrag']['wallpaper'] and r['afterDrag']['icons'] and z['returned']==1
 print({'home':t['homeAt'],'clock':t['clockMs'],'settings':t['settingsMs'],'warmClock':x['warmClock']['medianMs'],'warmSettings':t['warmSettings1Ms'],'homeSwipe':x['swipeHome']['medianMs'],'firstUpdate':y['fromStopwatch']['firstUpdateMs']['median'],'homeSubmitted':y['fromStopwatch']['firstMatchingSubmitMs']['median'],'motion':z['changesPerSecond'],'gap':z['largestGapMs'],'changes':r['changed'],'canvas':r['updates'],'peakFive':x['afterClockTap']['bestFiveSeconds']['perSecond'],'longest':r['intervals']['longest'][:1]})
summarize(ref,read(out/'Tabphone-fold16-motion.json'))
for arg in sys.argv[1:]:
 root=Path('tmp/next-'+arg)
 t=read(root/'times.json')
 print(arg)
 assert t['inputsUnchanged'] and t['wallpaper'] and t['scalarVerified'] and t['firstGlass']
 for k in ('jitBudget','browser','systemCPUs','engine','moduleKiB','refresh','clockDivisor','ramMiB','profile','scalar','share','asyncMailbox','readAhead','pool','batch','catchup','foreground','reduced'):
  assert t[k]==ref['options'][k],k
 assert {k for k,v in t['hashes'].items() if v!=ref['options']['hashes'].get(k)}==({'ikernel-system','compiler'} if t['rbIcons'] else set())
 log=root.with_suffix('.log').read_text(errors='replace')
 assert all(p not in log for p in ('RBTRACE ','[GPU] Pipeline rejected:','[GPU] Rejected Metal buffer','failed to build render pipeline'))
 print('poster exits',len(set(re.findall(r'ikernel: pid (\d+) [^\n]*?CollectionsPoster[^\n]*?signal 9',log))),'startup retry',bool(t.get('startupRetry')))
 full={'options':{k:v for k,v in t.items() if k not in ('framesMs','inputMs')}}
 for key,script,file in [('measurement','report.mjs','perf'),('timing','report-timeline.mjs','report'),('motion','report-motion.mjs','motion')]:
  data=subprocess.check_output(['node',script,str(root)])
  (root/(file+'.json')).write_bytes(data)
  if key!='motion':full[key]=json.loads(data)
 motion=read(root/'motion.json')
 safe=json.dumps(full,indent=2,ensure_ascii=False)+'\n'
 assert not any(word in safe+json.dumps(motion) for word in ['/Users/','/var/folders','rootfs.img','data.img','http://'])
 (root/'trial.json').write_text(safe)
 summarize(full,motion)
