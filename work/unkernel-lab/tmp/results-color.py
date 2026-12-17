from pathlib import Path
import json,re,hashlib
c=Path('../metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm')
def collect(file,compiler):
 t=Path(file).read_text().split('}')[0]
 results=dict(re.findall(r"^  ([a-zA-Z0-9_]+): '([^']*)'",t,re.M))
 print(len(results))
 assert len(results)==30
 return dict(sha256=hashlib.sha256(compiler.read_bytes()).hexdigest(),passed=sum(a=='ok' for a in results.values()),tests=results)
a=collect('tmp/test-color0.log',Path('tmp/gamma0/tabphone_metal.wasm'))
b=collect('tmp/test-color2.log',c)
assert a['passed']==28 and b['passed']==30
assert set(k for k in a['tests'] if a['tests'][k]!='ok')=={'gammaPiecewise','gammaOffset'}
d=dict(notes=['Playwright Chromium on macOS ARM64, WebGPU, local guest QuartzCore Metal library. Both runs use the same JavaScript renderer and test harness. Only the compiler changed.', 'A pass requires pipeline creation and reuse. Some tests also draw and verify readback. The two additional tests both compare all pixels.', 'The original crash did not record its function constants. These are isolated specializations reproducing the same translator error.'],before=a,after=b,readback={'sourceRGBA':[128,64,32,255],'width':32,'height':32,'gammaPiecewise':[32,0,0,255],'gammaOffset':[96,64,64,255]})
Path('../../outputs/Tabphone-color-checks.json').write_text(json.dumps(d,indent=2)+'\n')
