from pathlib import Path
src=Path('app/tests.mjs')
s=src.read_text().replace('OVER,EXPAND,SAMPLE,MASK,PACK','OVER,EXPAND,SAMPLE,MASK,PACK,MATRIX')
s=s.replace('  const capacity=makeSlot()', '''  assert.deepEqual(sizes(MATRIX,1),{input:48,output:12});
  assert.deepEqual(sizes(MATRIX,128*128),{input:131112,output:196608});
  const capacity=makeSlot()''').replace('op===MASK?4096:MAX_PIXELS','op===MASK?4096:op===MATRIX?16384:MAX_PIXELS')
s=s.replace('  Atomics.store(control,0,OFF);','''  Atomics.store(control,3,1);
  assert.equal(run(0,128,MATRIX),0);
  Atomics.store(control,3,0);
  Atomics.store(control,0,OFF);''')
src.write_text(s)
src=Path('app/measure.mjs')
s=src.read_text().replace("      if(process.env.RENDER==='1'){","""      if(process.env.MATRIX==='1')assert.ok(+info.matrices>0,'Expected Core Image matrix jobs');
      if(process.env.RENDER==='1'){""")
src.write_text(s)
src=Path('app/blend.mjs')
s=src.read_text().replace('export {colorShader};\n','')
s=s.replace("import {colorShader} from './color.mjs';","import {colorShader} from './color.mjs';\nexport {colorShader};")
src.write_text(s)
src=Path('Vetro/web/node/blend.mjs')
s=src.read_text().replace('// SAMPLE consumes four source pixels plus a pair of fractions per word.','''// SAMPLE consumes four source pixels plus a pair of fractions per word.
// MATRIX counts RGBAh pixels. The input starts with the five coefficient
// vectors and the output ends with one status word per pixel.''').replace('case SAMPLE: case MASK:if(n<=4096)return {input:n*20,output:n*4};break;', 'case SAMPLE: case MASK:return n<=4096?{input:n*20,output:n*4}:undefined;')
src.write_text(s)
src=Path('app/worker.mjs')
s=src.read_text().replace('    const budget=active?80000:panelReady?300000:1000000;', '''    // A parallel quantum is shared by all four cores. Very short
    // quanta repeatedly park the other workers at the clock horizon.
    const budget=machine.parallel&&panelReady?(active?240000:1400000):
      active?80000:panelReady?300000:1000000;''')
src.write_text(s)
src=Path('next/finalcheck.sh')
s=src.read_text().replace('node app/check-display.mjs','''serve_local matrix
node app/check-matrix.mjs "$site"
wait $localpid
node app/check-display.mjs''')
Path('accel/finalcheck.sh').write_text(s)
