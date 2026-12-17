from pathlib import Path
src=Path('Vetro/crates/vetro-machine/src')
old=Path('dispatch/base')
(src/'composite.rs').write_text((old/'composite.rs').read_text()+Path('dispatch/color.rs').read_text())
s=(old/'bridge.mjs').read_text().replace('MERGE_TABLE=8;','MERGE_TABLE=8,LUMA_TABLE=9;').replace('MERGE_TABLE?8:0','MERGE_TABLE?8:op===LUMA_TABLE?16:0').replace('    case MERGE_TABLE:', '    case LUMA_TABLE:if(n===65536)return {input:4,output:n*4}; break;\n    case MERGE_TABLE:')
Path('Vetro/web/node/blend.mjs').write_text(s)
app=Path('app')
s=(old/'blend.mjs').read_text().replace('export {mergeShader};',"""import {lumaShader} from './luma.mjs';
export {mergeShader,lumaShader};""").replace('MERGE_TABLE,disabledBit','MERGE_TABLE,LUMA_TABLE,disabledBit').replace('        [MERGE_TABLE,',"""        [LUMA_TABLE,lumaShader,'lumaTable','QuartzCore luma blend weights'],
        [MERGE_TABLE,""")
(app/'blend.mjs').write_text(s)
s=(old/'tests.mjs').read_text().replace('MERGE_TABLE} from','MERGE_TABLE,LUMA_TABLE} from').replace('  const capacity=makeSlot()', '''  assert.deepEqual(sizes(LUMA_TABLE,65536),{input:4,output:262144});
  for(const n of [1,65535,65537,NaN])assert.equal(sizes(LUMA_TABLE,n),undefined);
  const capacity=makeSlot()''').replace("[MERGE_TABLE,'mergeTable',8]","[MERGE_TABLE,'mergeTable',8],[LUMA_TABLE,'lumaTable',16]").replace('const count=op===MERGE_TABLE?','const count=op===MERGE_TABLE||op===LUMA_TABLE?')
(app/'tests.mjs').write_text(s)
s=(old/'display.mjs').read_text().replace("'halfSpans','mergeTables'","'halfSpans','mergeTables','lumaTables'").replace("if(counters[op]==='mergeTables')", "if(counters[op]==='mergeTables'||counters[op]==='lumaTables')")
(app/'display.mjs').write_text(s)
s=(old/'worker.mjs').read_text()
a=s.index('      const merge=swaps.')
b=s.index('      const distance=',a)
s=s[:a]+s[a:b].replace('merge','luma')+s[a:]
(app/'worker.mjs').write_text(s)
s=(old/'measure.mjs').read_text()
a=s.index('  if(process.env.MERGES===')
b=s.index('  if(process.env.CORNERS===',a)
s=s[:a]+s[a:b].replace('MERGES','LUMA').replace('distance-field merges','luma blends').replace('merge','luma')+s[a:]
(app/'measure.mjs').write_text(s)
