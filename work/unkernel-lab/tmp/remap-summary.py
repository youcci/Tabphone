from pathlib import Path
import json,sys,statistics
root=Path('../../outputs')
ledger=json.loads((root/'Tabphone-remap-launches.json').read_text())
actual=[r for r in ledger['runs'] if r['outcome']=='Full interaction trial']
assert len(actual)==len(sys.argv)-1
for run,name in zip(actual,sys.argv[1:]):
    p=json.loads((root/('Tabphone-'+name+'.json')).read_text())
    m=json.loads((root/('Tabphone-'+name+'-motion.json')).read_text())
    t=p['options']
    assert t['hashes']['unkernel-system']==run['cpuSha'] and t['fullAt']==run['homeSeconds'] and t['inputsUnchanged']
    assert t['afterDrag']['wallpaper'] and t['afterDrag']['icons'] and t['clockDivisor']==1 and t['clockTaps']==1 and run['guestGlassVerified']
    assert len(m['runs'])==1 and run['changes']==m['runs'][0]['changed']
    c=p['measurement']['counters']
    jit=c['jit']
    timing=[x for x in p['timing']['transitions']if x['from']=='stopwatch' and x['to']=='home']
    assert len(timing)==5
    run.update(report='Tabphone-'+name+'.json',sampleEndMs=round(c['ms']),attempts=jit['attempts'],browserCompiles=jit['attempts']-jit['hits'],browserCompileMs=round(jit['compileUs']/1000,2),
        firstUpdateMs=statistics.median([x['firstUpdateMs']for x in timing]),firstHomeSubmissionMs=statistics.median([x['firstMatchingSubmitMs']for x in timing]),perSecond=m['groups'][0]['changesPerSecond'])
    print(name,*[run[k]for k in ('homeSeconds','clockMs','settingsMs','clockReopenMs','swipeHomeMs','changes','largestGapMs','warmSettingsMs','attempts','browserCompiles','browserCompileMs','firstUpdateMs','firstHomeSubmissionMs')])
ledger['notes'].append("Each successful run links to its full report. JIT request totals at the last periodic sample include cache hits. Browser compiles subtract those hits. Compile duration sums synchronous WebAssembly.Module construction on all workers. It excludes guest code generation and background optimization. Frame deltas are medians over five Stopwatch to Home gestures.")
(root/'Tabphone-remap-launches.json').write_text(json.dumps(ledger,indent=2)+'\n')
