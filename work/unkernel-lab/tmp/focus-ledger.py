from pathlib import Path
import json,re,sys,statistics
root=Path('../../outputs')
all=[]
for key in sys.argv[1:]:
    d=Path('tmp/next-'+key)
    file=next(f for f in ('times','first-frame','failure') if (d/(f+'.json')).exists())
    f=json.loads((d/(file+'.json')).read_text())
    text=Path(str(d)+'.log').read_text(errors='replace')
    launches=f.get('launchesMs') if file=='first-frame' else json.loads((d/('failure-timeline.json' if file=='failure' else 'timeline.json')).read_text())['boots']
    delta=round(launches[1]-launches[0]) if len(launches)>1 else None
    dsc='First frame only' if file=='first-frame' else 'Full interaction trial' if file=='times' else 'Failed'
    r=dict(outcome=dsc,kernel=f['engine'],cpuSha=f['hashes']['unkernel-system'],cpus=f['systemCPUs'],quickRetry=f.get('quickRetry',False),twoPlane=f.get('ycbcr',False),launches=len(launches),betweenLaunchMarkersMs=delta)
    if f.get('homeCPU') is not None:r.update(affinity=f['homeCPU'],affinityVerified=f.get('homeCPUVerified',False))
    if file!='failure':assert f['inputsUnchanged']
    if file=='failure':
        counts=re.findall(r'([0-9]+) Metal packets · ([0-9]+) presents',text)
        if counts:r.update(lastMetalPackets=int(counts[-1][0]),lastPresents=int(counts[-1][1]))
        if f['reason']=='Timed out waiting for the guest display service':r['failure']='Display deadline expired'
        elif f['reason'].endswith("'Run failed'") and len(launches)==2:r['failure']='Two cold attempts, guest reported failure'
        else:r['failure']='Incomplete guest session'
    if file=='times':
        assert f['wallpaper'] and f['afterDrag']['wallpaper'] and f['afterDrag']['icons']
        assert f['clockTaps']==1 and f['clockDivisor']==1
        assert 'QuartzCore glass executed' in text
        r.update(homeSeconds=f['fullAt'],clockMs=f['clockMs'],settingsMs=f['settingsMs'],warmSettingsMs=f['warmSettings1Ms'],
            clockReopenMs=statistics.median(f['warmClock'+str(i)+'Ms'] for i in range(1,5)),swipeHomeMs=statistics.median(f[k+'Ms']for k in ['return','warmReturn1','warmReturn2','warmReturn3','settingsHome','clockHome1','backHome1']),
            changes=f['movement']['changed'],largestGapMs=round(f['movement']['largestGapMs'],1))
    if file=='first-frame':r['firstFrameSeconds']=f['firstFrameSeconds']
    r['guestSignalNine']=text.count('host signal 9')
    r['rejected']=bool(re.search('Pipeline rejected|abort_with|Metal link failed|unsupported function|Rejected GPU call',text))
    r['images']=re.findall(r'^\[GPU\] IOSurface 500 (\d+x\d+ 420[fv] matrix \d+)$',text,re.M)
    r['submissionsWithConversion']=text.count('[GPU] WebGPU converted IOSurface 500')
    r['guestBreakpoints']=text.count("ikernel: guest breakpoint")
    r['guestGlassVerified']='QuartzCore glass executed' in text
    digest={k:v for k,v in f['hashes'].items() if k!='unkernel-system'}
    if not all:controlHashes=digest
    assert digest==controlHashes and f['jitBudget']==262144 and f['systemCPUs']==16 and f['clockDivisor']==1 and f['ycbcr'] and not f['activity']
    assert Path('engine-'+f['engine']+'.wasm.sha256').read_text().strip()==r['cpuSha']
    all.append(r)
    print(key,dsc,len(launches),delta,r.get('homeSeconds')or r.get('firstFrameSeconds'),r.get('clockReopenMs'),r.get('swipeHomeMs'),r.get('changes'),r['guestSignalNine'],r['rejected'],len(r['images']),r['submissionsWithConversion'])
(root/'Tabphone-remap-launches.json').write_text(json.dumps({'notes':['Sequential fresh sessions. BetweenLaunchMarkersMs measures the interval between worker boot markers in one session including teardown and preparation. A first frame is never a Home Screen pass.','Times for a full session include any retry. Warm launches are medians of four Clock reopens and Home gestures are medians of seven returns. Changes are visible differences in the sampled icon rows over eight seconds.','Texture counts are log entries, not unique source images. A completed conversion indicates a validated command buffer, including submissions during the separate widget page test.'], 'commonBinaryHashes':controlHashes,'runs':all},indent=2)+'\n')
