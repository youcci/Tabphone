from pathlib import Path
import json,re,hashlib
out=Path('../../outputs')
def digest(name):
    return hashlib.sha256(Path(name).read_bytes()).hexdigest()
data={'browser':'Chromium 160.0.8195.19','host':'Apple M4 Max','guest':'Carryseed 0.3.1',
      'ramMiB':3840,'display':[1170,2532],'kernelBundle':digest('android.wasm'),
      'hz':50,'instructionsPerSample':5000003,'clockDivisor':1,
      'notes':['The profiles are cumulative from the start of the VM.',
               'The host had varying concurrent workloads. These single runs are diagnostic observations.',
               'The baseline and the first, abandoned accelerated attempt overlapped for about one minute starting after 250 seconds.',
               'The 8-worker run also uses the updated input queue, 8-second pause before the Clock tap and one possible retry.',
               'Guest shutdown and timeout counts are lower bounds from the visible console.'],
      'boots':[]}
for letter,workers,threshold in [('a',4,131072),('c',4,65536),('d',8,65536)]:
    path=Path('tmp/profile-'+letter)
    log=path.with_suffix('.log').read_text()
    kernel='ikernel-0.3.1'+('' if letter=='a' else '-fast')+'-trace'
    row={'variant':('original' if letter=='a' else 'accelerated'),'workers':workers,'jitBudget':threshold,
         'ikernel':digest(kernel),'snapshots':[]}
    for line in (path/'profile.jsonl').read_text().splitlines():
        p=json.loads(line)
        s={k:p[k] for k in ('durationMs','totals','tiers','jit')}
        s['ikernelTimeSamples']=next((f['timeSamples'] for f in p['files'] if f['path']=='/tmp/ikernel'),0)
        s['ikernelPctOfUserspace']=round(100*s['ikernelTimeSamples']/max(1,s['totals']['user']),1)
        s['approxArmMips']=round(s['totals']['insns']*5000.003/s['durationMs'])
        row['snapshots'].append(s)
    row['observedWidgetTimeouts']=len(set(re.findall(r'ends pid (\d+): .*?ChronodWidgetExtensionWatchdog',log)))
    row['observedPosterTimeouts']={event:len(set(re.findall(r'ends pid (\d+): .*?'+event+' watchdog transgression: .*?CollectionsPoster',log))) for event in ('scene-create','process-launch')}
    row['chronodBreakpoint']='ChronoCore.framework/Support/chronod pid ' in log and 'guest breakpoint' in log
    row['backlightWatchdog']='BLS TSM watchdog' in log
    if letter=='a':row['outcome']='Stopped after the SpringBoard backlight watchdog and an early swipe on the spinner. No measured Home time.'
    if letter=='c':row.update({'lockAt':293.611,'homeAt':369.694,'wallpaper':False,'outcome':'No visible Clock within 180 seconds of one tap.'})
    if (path/'times.json').exists():row['interactionTest']=json.loads((path/'times.json').read_text())
    data['boots'].append(row)
    print(letter,row['observedWidgetTimeouts'],row['observedPosterTimeouts'],[(round(s['durationMs']/1000),s['approxArmMips'],s['ikernelPctOfUserspace']) for s in row['snapshots'][:5]])
(out/'Tabphone-ARM64-profiles.json').write_text(json.dumps(data,indent=2)+'\n')
