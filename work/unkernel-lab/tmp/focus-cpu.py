import re,json,sys
from pathlib import Path
src=Path('tmp')
dst=Path('../../outputs/Tabphone-remap-cpu-tests.json')
summary={'description':['Same pinned unkernel CPU and 262144 JIT build threshold. Full test programs can set their own thresholds. The earlier fold control was built from the same pin and its Chromium JIT harness was reproduced byte for byte.','Randomized cases are from the upstream lockstep tests with explicit invalidations, faults, interrupts and copy-on-write. Compile counts in those cases are separate from totals across the entire WebAssembly suite. No phone image or guest timings are involved.','The first spare build failed the inter-module chaining test. All spare results in this report are from the corrected version using the original primary mask.'], 'source':'865724bf6140b5d5edeb31db6306db4a5afd8d74', 'kernels':{}}
for k in sys.argv[1:]:
    text=(src/('kw-fold-suite.log' if k=='fold' else 'focusjit-'+k+'-test.log')).read_text()
    n=re.search(r'Build Summary: 55/55 steps succeeded; (\d+)/(\d+) tests passed .(\d+) skipped',text)
    ok,total,skip=map(int,n.groups())
    assert ok+skip==total
    raw=None
    res=dict(systemKernelSha256=Path('engine-'+k+'.wasm.sha256').read_text().strip(),buildStepsPassed=55,nativePassed=ok,nativeSkipped=skip,modes={})
    for line in text.splitlines():
        if line.startswith('a64 jit fuzz:'):
            assert raw is None
            raw=list(map(int,re.search(r'fuzz: (\d+) programs: (\d+) compiles \((\d+) regions grown\), (\d+) entries, (\d+) hand-backs, (\d+) flushes',line).groups()))
        if not re.match(r'^a64\S* unit ',line):continue
        row=re.match(r'(\S+) unit \(wasm64\+jit\): (\d+) passed, (\d+) skipped, 0 failed; host: (\d+) compiles, (\d+) frees, 0 compile failures, 0 left installed,',line)
        name=row.group(1)
        passed,skipped,compiles,frees=map(int,row.groups()[1:])
        assert raw[0]==300 and compiles==frees and name not in res['modes']
        res['modes'][name]=dict(passed=passed,skipped=skipped,failed=0,compiles=compiles,frees=frees,compileFailures=0,leftInstalled=0,randomized=dict(zip(('programs','compiles','regionsGrown','entries','handbacks','flushesDuringCompile'),raw)))
        raw=None
    assert len(res['modes'])==6 and 'FAIL ' not in text and raw is None
    tests={'reasons':['JIT release history','JIT reason sampling'],'fold':[], 'remap':['identical remap','remapped unchanged code','remapped code marks']}
    tests['spare']=tests['remap']+['a conflicting cold block','a compiled overflow block']
    tests['guard']=tests['spare']+['two warming entries keep','an equally warm overflow']
    for label in tests[k]+['modules entered by compiled code (chaining)']:
        assert sum(label in line and line.startswith('ok   wasm64+jit') for line in text.splitlines())==6,label
    summary['kernels'][k]=res
    print(k,ok,skip,res['modes']['a64']['passed'],res['modes']['a64']['randomized']['compiles'])
if len(sys.argv)>=5:
    a,b,c,d=[summary['kernels'][n]['modes'] for n in ('fold','reasons','remap','spare')]
    for mode in a:
        assert a[mode]['randomized']==b[mode]['randomized']
        print(mode,a[mode]['randomized']['compiles'],c[mode]['randomized']['compiles'],d[mode]['randomized']['compiles'])
    dst.write_text(json.dumps(summary,indent=2)+'\n')
