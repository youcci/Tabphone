from pathlib import Path
p=Path('metal-bridge/src/blur.rs')
s=p.read_text().replace('pub const NAMES:', '''// The single-pass program has its own AIR body, but shares the offset,
// weight, optional alpha division and EDR bindings with narrow blur.
pub const SINGLE: usize = 149;
pub const NAMES:''')
p.write_text(s)
p=Path('metal-bridge/src/lib.rs')
s=p.read_text().replace('let blur = (80..96).contains(&profile);','let blur = matches!(profile, 80..=95 | blur::SINGLE);').replace('        80..=95 if params.is_empty()', '''        blur::SINGLE if params.is_empty() => "single_pass_blur_3_lph",
        80..=95 if params.is_empty()''').replace('(81..92).contains(&self.profile)','matches!(self.profile, 81..=91 | blur::SINGLE)').replace('81..=91 | 93..=95)', '81..=91 | 93..=95 | blur::SINGLE)').replace('81..=91 | 94 | 95)', '81..=91 | 94 | 95 | blur::SINGLE)')
p.write_text(s)
p=Path('app/metal-blur.mjs')
s=p.read_text().replace('  const a=alphaFunctions.indexOf(fs);',"""  if(fs==='single_pass_blur_3_lph')return vs==='downsample_blur_vert_lph'?149:0;
  const a=alphaFunctions.indexOf(fs);""").replace('export function blurBindings','export const alphaBlur=profile=>profile===94||profile===95;\nexport function blurBindings').replace('pipe.blur>=94','alphaBlur(pipe.blur)')
p.write_text(s)
p=Path('app/metal-state.mjs')
p.write_text("import {alphaBlur} from './metal-blur.mjs';\n"+p.read_text().replace('pipe.blur&&pipe.blur<94','pipe.blur&&!alphaBlur(pipe.blur)'))
p=Path('app/check-blur.mjs')
s=p.read_text().replace('...analytic].entries()){',"""...analytic,'single_pass_blur_3_lph','single_pass_blur_3_lph'].entries()){
      const single=fs==='single_pass_blur_3_lph',divide=single&&i%2===0;
      const label=divide?fs+' with alpha division':fs;""").replace('92,i>=17?3:4','92,i>=17&&!single?3:4').replace('results[fs]','results[label]').replace('      if(i<12){',"""      if(single){
        // Four distinct quadrants. Each tap contributes exactly one quarter.
        // Test the guest's optional alpha divide and RGB-only EDR scale.
        for(let j=0;j<3;j++)contents.set([0.5,0.5,0,0],j*12+4);
        contents.fill(0,128);
        contents.set([-0.25,-0.25,0.25,-0.25,-0.25,0.25,0.25,0.25],128);
        half.setFloat16(576,0.25,true);
        half.setFloat16(592,Number(divide),true);
        const colors=[0x80000080,0x80008000,0x80800000,0x80808080];
        gpu.queue.writeTexture({texture:input.handle},
          new Uint32Array(1024).map((_,k)=>colors[(k%32>=16?1:0)+(k>=512?2:0)]),{bytesPerRow:128},size);
      }else if(i<12){""").replace('if(i<12)render.samplers','if(i<12||single)render.samplers').replace('expected=displaced?', 'expected=single?(divide?0xff404040:0x80202020):displaced?').replace("length,37);","length,39);")
p.write_text(s)
