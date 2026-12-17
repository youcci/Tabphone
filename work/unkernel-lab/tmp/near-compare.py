from pathlib import Path
import math,json,sys,statistics,shutil,re
root=Path('../../outputs')
def result(slug,name):
    src=Path('tmp/next-'+slug)
    data=json.loads((root/('Tabphone-'+name+'.json')).read_text())
    motion=json.loads((root/('Tabphone-'+name+'-motion.json')).read_text())['groups'][0]
    t=data['options']
    r=data['timing']
    p=data['measurement']
    assert t['inputsUnchanged'] and t['wallpaper'] and t['afterDrag']['wallpaper'] and t['afterDrag']['icons']
    assert not t.get('startupRetry')
    assert t['systemCPUs']==16 and t['clockDivisor']==1 and t['jitBudget']==262144
    assert t['engine'] in ('fold','near') and not t['hostProfile'] and not t['activity']
    assert not t.get('ycbcr') and 'homeCPU' not in t
    assert t['hashes']['unkernel-system']==Path('engine-'+t['engine']+'.wasm.sha256').read_text().strip()
    assert len(p['warmClock']['samples'])==4 and len(p['swipeHome']['samples'])==7
    assert r['fromStopwatch']['firstMatchingSubmitMs']['count']==5
    assert motion['returned']==1 and motion['seconds']==8
    logfile=Path('tmp/next-'+slug+'.log').read_text(errors='replace')
    assert re.search('QuartzCore glass executed: glass_background_(sdf_)?cr_lph',logfile)
    assert not re.search('Pipeline rejected|abort_with|Metal link failed|unsupported function|Rejected GPU call',logfile)
    for picture,path in [('home','lab-home'),('panel','lab-panel'),('return','after-drag')]:
        shutil.copyfile(src/(path+'.png'),root/('Tabphone-'+name+'-'+picture+'.png'))
    item=dict(report='Tabphone-'+name+'.json',engine=t['engine'],homeSeconds=p['fullHomeSeconds'],clockMs=p['clockMs'],clockTaps=t['clockTaps'],settingsMs=t['settingsMs'],settingsReopenMs=t['warmSettings1Ms'],warmClockMs=p['warmClock']['medianMs'],swipeMs=p['swipeHome']['medianMs'],firstUpdateMs=r['fromStopwatch']['firstUpdateMs']['median'],homeSubmitMs=r['fromStopwatch']['firstMatchingSubmitMs']['median'],motionChanges=round(motion['changesPerSecond']*8),gapMs=motion['largestGapMs'],signalNine=logfile.count('host signal 9'),posterNine=len(re.findall(r'CollectionsPoster[^\n]*host signal 9',logfile)))
    print(*item.values())
    return t,item
sets=[('eo','near-control-16'),('ep','near-16'),('et','near-control-16-repeat')]
if len(sys.argv)>1:sets+=[(sys.argv[1],'near-16-reverse'),(sys.argv[2],'near-control-16-reverse')]
runs=[result(*x) for x in sets]
a=runs[0][0]
for b,item in runs[1:]:
    assert [k for k in a['hashes'] if a['hashes'][k]!=b['hashes'][k]]==(['unkernel-system'] if a['engine']!=b['engine'] else [])
    keys=list(a)[:list(a).index('ramMiB')+1]
    assert set(k for k in keys if a[k]!=b[k])==({'hashes','engine'} if a['engine']!=b['engine'] else set())
data={'description':'Completed full-screen Chromium runs in chronological order. Each uses 16 workers and an ordinary clock. Every non-CPU asset hash and timing option matched. Home required wallpaper and icons.','notes':['Within each session warmClockMs is the median of four reopens and swipeMs is the median of seven verified app-to-Home gestures.','FirstUpdateMs and homeSubmitMs are the medians of five Stopwatch returns. The first update can still be the prior app.','Motion counts changes in the sampled portion of the icon grid during eight seconds. Signal counts use guest log lines.'],'trials':[b for a,b in runs]}
(root/'Tabphone-near-comparison.json').write_text(json.dumps(data,indent=2)+'\n')
