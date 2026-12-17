from pathlib import Path
import math,json,sys,shutil,re
root=Path('../../outputs')
def result(slug,name):
    src=Path('tmp/next-'+slug)
    target='Tabphone-'+name
    data=json.loads((root/(target+'.json')).read_text())
    motion=json.loads((root/(target+'-motion.json')).read_text())['groups'][0]
    trial=data['options']
    r=data['timing']
    p=data['measurement']
    assert trial['inputsUnchanged'] and trial['wallpaper'] and trial['afterDrag']['wallpaper'] and trial['afterDrag']['icons']
    assert not trial.get('startupRetry')
    assert trial['systemCPUs']==16 and trial['clockDivisor']==1 and trial['jitBudget']==262144
    assert trial['engine'] in ('fold','stack') and not trial['hostProfile'] and not trial['activity']
    assert trial['hashes']['unkernel-system']==Path('engine-'+trial['engine']+'.wasm.sha256').read_text().strip()
    assert len(p['warmClock']['samples'])==4 and len(p['swipeHome']['samples'])==7
    assert r['fromStopwatch']['firstMatchingSubmitMs']['count']==5
    assert motion['returned']==1 and motion['seconds']==8
    logfile=Path('tmp/next-'+slug+'.log').read_text(errors='replace')
    assert re.search('QuartzCore glass executed: glass_background_(sdf_)?cr_lph',logfile)
    fl=[s for s in logfile.splitlines() if re.search('Pipeline rejected|signal 9|abort_with|Metal link failed|unsupported function|ended without notice',s)]
    print(name, 'flags',len(fl),[s[:132] for s in fl[:3]])
    print('full,Clock,Settings,reopens,swipes,changes',p['fullHomeSeconds'],p['clockMs'],trial['settingsMs'],p['warmClock']['medianMs'],p['swipeHome']['medianMs'],int(motion['changesPerSecond']*8))
    print('Settings reopen, warm_clock_range, first_update_ms, first_verified_swipe_ms, best5, changes, max_gap',trial['warmSettings1Ms'],p['warmClock']['samples'],r['fromStopwatch']['firstUpdateMs']['median'],r['fromStopwatch']['firstMatchingSubmitMs']['median'],p['afterClockTap']['bestFiveSeconds']['perSecond'],motion['changesPerSecond'],motion['largestGapMs'])
    for picture,path in [('home','lab-home'),('panel','lab-panel'),('return','after-drag')]:
        shutil.copyfile(src/(path+'.png'),root/(target+'-'+picture+'.png'))
    return trial
a=result('ej','stack-control-resume')
if len(sys.argv)>1:
    b=result(sys.argv[1],'stack-resume')
    assert [k for k in a['hashes'] if a['hashes'][k]!=b['hashes'][k]]==['unkernel-system']
    keys=list(a)[:list(a).index('ramMiB')+1]
    assert set(k for k in keys if a[k]!=b[k])=={'hashes','engine'}
    print('All remaining options and binary hashes match')
