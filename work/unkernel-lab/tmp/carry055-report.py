from pathlib import Path
import json,sys,subprocess,hashlib
out=Path('../../outputs')
folder=Path('tmp/next-'+sys.argv[1])
def read(p):return json.loads(Path(p).read_text())
def summary(name):
    return json.loads(subprocess.check_output(['node','report'+name+'.mjs',str(folder)]))
control=read(out/'Tabphone-fold16.json')
t=read(folder/'times.json')
assert t['inputsUnchanged'] and t['wallpaper'] and t['scalarVerified'] and t['firstGlass']
assert not t.get('startupRetry')
assert '0.5.5' in t['guestVersion']
for k in ('jitBudget','browser','systemCPUs','engine','moduleKiB','refresh','clockDivisor','ramMiB','profile','scalar','share','asyncMailbox','readAhead','pool','batch','catchup','foreground','reduced'):
    assert t[k]==control['options'][k],k
assert {k for k in t['hashes'] if t['hashes'][k]!=control['options']['hashes'].get(k)}=={'ikernel-system'}
assert t['hashes']['ikernel-system']==read('tmp/next-v055/first-frame.json')['hashes']['ikernel-system']
full={'options':{k:v for k,v in t.items() if k not in ('framesMs','inputMs')}, 'measurement':summary(''),'timing':summary('-timeline')}
motion=summary('-motion')
def compact(h,m):
 t=h['options']
 return {'systemGuest':t['guestVersion'],'hash':t['hashes']['ikernel-system'],'home':t['homeAt'],'clock':t['clockMs'],'settings':t['settingsMs'],'warmClock':h['measurement']['warmClock']['medianMs'],'homeSwipe':h['measurement']['swipeHome']['medianMs'],'returnSubmit':h['timing']['fromStopwatch']['firstMatchingSubmitMs'],'moves':m['groups'][0]['changesPerSecond'],'maxGapMs':m['groups'][0]['largestGapMs'],'returned':m['groups'][0]['returned']}
comparison=[compact(control,read(out/'Tabphone-fold16-motion.json')),compact(full,motion)]
print(json.dumps(comparison,indent=2))
record={'test':'System guest kernel substitution only. Same resident guest services and disk images. No package setup or Mac host software.','control':'bd87e21b3bb9a41fcab53dddb2c9ccc596fe2065','candidate':'3cee4aa86eeabc515bfb7c9192ab37c425bb03db','comparison':comparison,'candidateRun':full,'drag':motion}
data=json.dumps(record,indent=2)+'\n'
assert not any(x in data for x in ('/Users/','private/var','data:image','localStorage','/tmp/'))
(out/'Tabphone-carryseed-055.json').write_text(data)
