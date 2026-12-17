from pathlib import Path
p=Path('Vetro/web/node/blend.mjs')
s=p.read_text().replace('MATRIX=5,TINT=6;','MATRIX=5,TINT=6,SAMPLE_HALF=7;').replace('op===TINT?2:0','op===TINT?2:op===SAMPLE_HALF?4:0')
s=s.replace('    case TINT:', '    case SAMPLE_HALF:if(n<=4096)return {input:n*36,output:n*4}; break;\n    case TINT:')
p.write_text(s)
p=Path('app/blend.mjs')
s="""import {halfSpanShader} from './half-span.mjs';
"""+p.read_text().replace('MATRIX,TINT,disabledBit','MATRIX,TINT,SAMPLE_HALF,disabledBit')
a=s.index('      // Keep the existing kernels')
b=s.index('      if(this.closed)return;',a)
s=s[:a]+'''      // Build the optional kernels concurrently. A failed operation
      // falls back independently of the other pipelines.
      await Promise.all([
        [MATRIX,colorShader,'matrix','RenderBox color matrix'],
        [TINT,tintShader,'tint','QuartzCore BGRA8 color transform'],
        [SAMPLE_HALF,halfSpanShader,'sampleHalf','QuartzCore half-float sampling']
      ].map(async([op,code,entryPoint,label])=>{
        try{
          const module=d.createShaderModule({code,label});
          this.pipelines[op]=await d.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint}});
        }catch{this.pipelines[op]=null;}
      }));
'''+s[b:]
p.write_text(s)
for file in ['app/ui.js','app/display.mjs']:
 p=Path(file);p.write_text(p.read_text().replace("'matrices','tints'","'matrices','tints','halfSpans'"))
p=Path('app/tests.mjs')
s=p.read_text().replace('MASK,PACK,MATRIX,TINT','MASK,PACK,MATRIX,TINT,SAMPLE_HALF').replace('op===MASK||op===TINT?', 'op===MASK||op===SAMPLE_HALF||op===TINT?').replace('    else if(max===4096)', '    else if(op===SAMPLE_HALF)assert.equal(input,9*output);\n    else if(max===4096)')
s=s.replace('  assert.equal(run(0,4097,TINT),0);','''  assert.equal(run(0,4097,TINT),0);
  Atomics.store(control,3,4);
  assert.equal(run(0,128,SAMPLE_HALF),0);''')
p.write_text(s)
p=Path('app/check-pixels.mjs')
s="""import {checkHalfSpans} from './span-cases.mjs';
"""+p.read_text().replace("section('fn sample_local(','impl Scratch {')","section('const SPAN_BYTE:', 'impl Scratch {')").replace('verify,memory,resample,pack,rows','verify,memory,resample,resample_half,pack,rows')
s+="""const wideSamples=checkHalfSpans(a,n=>{resample_half(p,n);return true;});
assert.equal(wideSamples,67968);
console.log('Verified',wideSamples,'half-float samples in Wasm.');
"""
p.write_text(s)
p=Path('app/verify-pixels.rs')
s=p.read_text()+"""
#[unsafe(no_mangle)]
pub unsafe extern "C" fn resample_half(ptr: *mut u8, n: usize) {
    sample_half_local(unsafe { core::slice::from_raw_parts_mut(ptr, n * 36) });
}
"""
p.write_text(s)
p=Path('app/check-blend.mjs')
s="""import {checkHalfSpans} from './span-cases.mjs';
"""+p.read_text().replace('      postMessage({pixels,times,converted:expected.length,sampled,packed});','''      const halfSpans=checkHalfSpans(data,n=>run(0,n,API.SAMPLE_HALF));
      postMessage({pixels,times,converted:expected.length,sampled,packed,halfSpans});''').replace('  },worker);',"""  },worker+'\\n'+checkHalfSpans.toString());""").replace('result.count,40','result.count,82').replace('assert.equal(test.packed,126974);','assert.equal(test.packed,126974);assert.equal(test.halfSpans,67968);')
p.write_text(s)
for file in ['app/measure.mjs','stretch/qa.mjs','stretch/coverage.mjs','stretch/bench.mjs']:
 p=Path(file);s=p.read_text();i=s.index('      if(process.env.TINT')
 p.write_text(s[:i]+"""      if(process.env.HALF_SPANS==='1')assert.ok(+info.halfSpans>0,'Expected QuartzCore half-float samples');
"""+s[i:])
