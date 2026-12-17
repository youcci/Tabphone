from pathlib import Path
p=Path('Vetro/web/node/blend.mjs')
s=p.read_text().replace('SAMPLE_HALF=7;', 'SAMPLE_HALF=7,MERGE_TABLE=8;').replace('SAMPLE_HALF?4:0;', 'SAMPLE_HALF?4:op===MERGE_TABLE?8:0;').replace('    case TINT:', '''    case MERGE_TABLE:if(n===65536)return {input:4,output:n*16}; break;
    case TINT:''')
p.write_text(s)
p=Path('app/blend.mjs')
s="""import {mergeShader} from './merge.mjs';
export {mergeShader};
"""+p.read_text().replace('SAMPLE_HALF,disabledBit','SAMPLE_HALF,MERGE_TABLE,disabledBit').replace('        [MATRIX,colorShader','''        [MERGE_TABLE,mergeShader,'mergeTable','QuartzCore distance and normal table'],
        [MATRIX,colorShader''')
p.write_text(s)
for file in ['ui.js','display.mjs']:
 p=Path('app/'+file)
 s=p.read_text().replace("'tints','halfSpans'","'tints','halfSpans','mergeTables'").replace('      c.dataset.processedPixels=', '      if(counters[op]===\'mergeTables\')return;\n      c.dataset.processedPixels=')
 p.write_text(s)
p=Path('app/tests.mjs')
s=p.read_text().replace('MATRIX,TINT,SAMPLE_HALF}', 'MATRIX,TINT,SAMPLE_HALF,MERGE_TABLE}').replace("  const capacity=makeSlot()",'''  assert.deepEqual(sizes(MERGE_TABLE,65536),{input:4,output:1048576});
  for(const n of [1,65535,65537,NaN])assert.equal(sizes(MERGE_TABLE,n),undefined);
  const capacity=makeSlot()''').replace('  Atomics.store(control,3,0);\n  Atomics.store(control,0,OFF);','''  Atomics.store(control,3,8);
  assert.equal(run(0,65536,MERGE_TABLE),0);
  Atomics.store(control,3,0);
  Atomics.store(control,0,OFF);''').replace("[SAMPLE_HALF,'sampleHalf',4]","[SAMPLE_HALF,'sampleHalf',4],[MERGE_TABLE,'mergeTable',8]").replace('    control.set([REQUEST,128,op,0]);','    const count=op===MERGE_TABLE?65536:128;\n    control.set([REQUEST,count,op,0]);').replace('[DONE,128,op,flag]','[DONE,count,op,flag]').replace('assert.equal(run(0,128,op),0);','assert.equal(run(0,count,op),0);')
p.write_text(s)
p=Path('app/worker.mjs')
s=p.read_text().replace('      const distance=swaps.vetro_distance_pixels();',"""      const merge=swaps.vetro_merge_pixels();
      if(merge)log+='[merge] '+(merge>>32n)+' WebGPU table pixels, '+(merge&0xffffffffn)+' Wasm table pixels\\n';
      const distance=swaps.vetro_distance_pixels();""")
p.write_text(s)
p=Path('app/measure.mjs')
s=p.read_text().replace("  if(process.env.CORNERS==='1'){",r"""  if(process.env.MERGES==='1'){
    const line=(await page.locator('#log').textContent()).split('\n').findLast(s=>s.startsWith('[merge] '));
    const counts=line?.match(/^\[merge\] (\d+) WebGPU table pixels, (\d+) Wasm table pixels$/);
    assert.ok(counts&&+counts[1]+ +counts[2]>0,'Expected translated distance-field merges');
    if(process.env.WEBGPU==='1'){
      assert.ok(+counts[1]>0&&+counts[2]===0,'Expected WebGPU table reuse');
      assert.equal(await page.locator('canvas').evaluate(c=>+c.dataset.mergeTables),1);
    }
    console.log('Last worker sample',line);
  }
  if(process.env.CORNERS==='1'){""")
p.write_text(s)
