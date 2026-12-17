// SPDX-License-Identifier: AGPL-3.0-only
// Experimental build-time adapter for the pinned unkernel JS sources.
// The same virtual epoch is shared by every CPU. Leave all host timers,
// performance measurements, frame capture and benchmark guests untouched.
import {readFileSync} from 'node:fs';

export function slowClock(divisor){
  if(divisor!==8)throw Error('Unsupported diagnostic clock');
  return {name:'system-clock-test',setup(build){
    build.onLoad({filter:/\/vendor\/js\/core\/(wasi|cpu)\.ts$/},({path})=>{
      let contents=readFileSync(path,'utf8');
      function replaceOnce(a,b){
        if(contents.split(a).length!==2)throw Error('Clock adapter needs review for '+path);
        contents=contents.replace(a,b);
      }
      if(path.endsWith('/cpu.ts')){
        // Secondary CPU workers exist only for the system run.
        const time='(performance.timeOrigin + performance.now() - (clock ? clock[0]! : init.epochMs))';
        replaceOnce(time+' * 1e6',time+' * (1e6 / '+divisor+')');
        replaceOnce('BigInt(Date.now())','BigInt(Math.floor((clock ? clock[0]! : init.epochMs) + '+time+' / '+divisor+'))');
      }else{
        replaceOnce('return performance.now() + this.monoOffset;',
          'return (performance.now() + this.monoOffset) / '+divisor+';');
        replaceOnce('(performance.now() + w.monoOffset) * 1e6','w.monotonicMs() * 1e6');
        replaceOnce('BigInt(Date.now())','BigInt(Math.floor(performance.timeOrigin + performance.now() / '+divisor+'))');
      }
      return {contents,loader:'ts'};
    });
  }};
}
