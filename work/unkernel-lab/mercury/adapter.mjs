// SPDX-License-Identifier: AGPL-3.0-only
// Only enable with the matching compiler. Stop on any changed insertion
// point. Other builds, including the visitor site, use the original code.
import {readFileSync} from 'node:fs';
export function installMercury(build){
  build.onLoad({filter:/\/app\/metal-(pipeline|render)\.mjs$/},({path})=>{
    let contents=readFileSync(path,'utf8');
    const once=(a,b)=>{
      if(contents.split(a).length!==2)throw Error('Review Mercury adapter at '+a);
      contents=contents.replace(a,b);
    };
    if(path.endsWith('metal-pipeline.mjs')){
      contents="import {prelude as mercuryPrelude,mercuryFlags} from '../unkernel-lab/mercury/bindings.mjs';\n"+contents;
      once('const siri=siriProfile(vs,fs);',`const siri=siriProfile(vs,fs);
    const flower=vs==='celosia::vertexShader'&&fs==='celosia::fragmentShader';`);
      once('if(!path&&!material','if(!flower&&!path&&!material');
      // Celosia requests 2x with sRGB and D16. Keep descriptor matching,
      // placements and heap sizes in Metal units. Only WebGPU allocations,
      // their memory charge and pipeline state see four coverage samples.
      once('(samples===1||samples===4)', '(samples===1||samples===4||flower&&samples===2&&target===81&&depth===250&&!stencil&&slots===1)');
      once('multisample:{count:samples,','multisample:{count:samples===2?4:samples,');
      once('samples===(multi?4:1)','(samples===(multi?4:1)||multi&&samples===2&&(fmt===81||fmt===250))');
      once('let physical=size;', 'let physical=samples===2?size*2:size;');
      once('sampleCount:samples,dimension','sampleCount:samples===2?4:samples,dimension');
      once('fixed||siri===72||maps===76','fixed||siri===72||flower&&p===72||maps===76');
      once('4:siri?0:maps?', '4:(siri||flower)?0:maps?');
      once('check((siri||u32(v,84)>0)', 'check((siri||flower||u32(v,84)>0)');
      once('if(path){vertexProfile=141;',`const mercury=flower?mercuryFlags(params(72)):null;
    if(flower){vertexProfile=150;fragmentProfile=151;}else if(path){vertexProfile=141;`);
      once("const prelude=path?'':","const prelude=flower?mercuryPrelude:path?'':");
      once("label:maps?'Guest VectorKit'", "label:flower?'Guest Mercury':maps?'Guest VectorKit'");
      once('luma,siri,maps,spline,blur,brim','luma,siri,mercury,maps,spline,blur,brim');
    }else{
      contents="import {mercuryBindings} from '../unkernel-lab/mercury/bindings.mjs';\n"+contents;
      once('const glass=!pipe.path', 'const glass=!pipe.mercury&&!pipe.path');
      once('t.samples===4&&r.samples===1','(t.samples===4||t.samples===2)&&r.samples===1');
      once('pipe.siri||pipe.analytic?512','pipe.mercury||pipe.siri||pipe.analytic?512');
      once('if(!pipe.siri&&!pipe.maps)copy(', 'if(!pipe.mercury&&!pipe.siri&&!pipe.maps)copy(');
      once('}else if(pipe.siri){','}else if(pipe.mercury){mercuryBindings(this,pipe,entries,copy,uniforms);\n    }else if(pipe.siri){');
    }
    return {contents,loader:'js'};
  });
}
