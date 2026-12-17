// SPDX-License-Identifier: GPL-3.0-or-later
import {gpuView} from '../../app/metal-view.mjs';
import {check} from '../../app/metal-wire.mjs';

export const prelude=`
struct AirVertex {
  @builtin(position) f0:vec4f,
  @location(0) f1:vec3f,
  @location(1) f2:vec3f,
  @location(2) f3:vec2f,
  @location(3) f4:vec2f,
  @location(4) f5:f32,
}
@group(0) @binding(0) var<uniform> metalData:array<vec4u,32>;
@group(0) @binding(1) var<storage,read> positionData:array<u32>;
@group(0) @binding(2) var<storage,read> normalData:array<u32>;
@group(0) @binding(3) var<storage,read> uvData:array<u32>;
@group(0) @binding(4) var<storage,read> adaptData:array<u32>;
@group(0) @binding(5) var colorFilter:sampler;
@group(0) @binding(6) var noiseFilter:sampler;
`+Array.from({length:12},(_,i)=>'@group(0) @binding('+(i+7)+') var image'+i+':texture_2d<f32>;').join('\n')+`
@vertex fn vs(@builtin(vertex_index) v:u32)->AirVertex {
  return airVertex(v);
}
@fragment fn fs(a:AirVertex)->@location(0) vec4f {
  return airFragment(a.f0,a.f1,a.f2,a.f3,a.f4,a.f5);
}
`;

// The two fragment constants are boolean flags. Read in Metal index order
// even when the guest serialized them in a different order.
export function mercuryFlags(bytes){
  const flags=new Map(),v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  check(bytes.length===80,'Mercury specialization count');
  for(const p of [0,40]){
    const id=v.getUint32(p,true),type=v.getUint32(p+4,true);
    check(id<=1&&type===53&&bytes[p+8]<=1&&!flags.has(id),'Mercury specialization');
    flags.set(id,!!bytes[p+8]);
  }
  return {secondary:flags.get(0),tablet:flags.get(1)};
}

export function mercuryBindings(render,pipe,entries,copy,uniforms){
  const {cmd,encoder,vertex,fragment,scratch,textures}=render;
  const {gpu}=cmd;
  const bind=(binding,resource)=>entries.push({binding,resource});
  // Four independent packed streams. Snapshot each after all preceding
  // blits. The same per-draw vertex and scratch budgets remain in force.
  for(const [binding,slot,stride] of [[1,0,12],[2,1,12],[3,2,8],[4,8,12]]){
    const stream=vertex.get(slot);
    check(stream,'missing Mercury stream '+slot);
    const [id,at]=stream,resource=cmd.objects.get(id);
    const length=resource?.size-at;
    check(Number.isSafeInteger(length)&&length>=stride&&length<=16<<20&&!(at%4)&&!(length%4),
      'Mercury stream size '+slot);
    render.reserve(length);
    const buffer=gpu.createBuffer({size:length,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.STORAGE});
    scratch.push(buffer);
    encoder.copyBufferToBuffer(render.get(id,at,length),at,buffer,0,length);
    bind(binding,{buffer});
  }
  copy(vertex,3,0,16);copy(vertex,4,16,144);copy(vertex,9,160,16);
  copy(fragment,3,176,16);copy(fragment,5,192,6);copy(fragment,6,208,28);copy(fragment,7,240,88);
  const filters={minFilter:'linear',magFilter:'linear',mipmapFilter:'linear'};
  bind(5,cmd.mercuryColor??=gpu.createSampler(filters));
  bind(6,cmd.mercuryNoise??=gpu.createSampler({...filters,addressModeU:'repeat',addressModeV:'repeat'}));
  // Slot 11 has an explicit is_null_texture test in the guest program.
  // Provide a valid existing view for the unused binding in that case.
  const dark=!!textures.get(11);
  gpu.queue.writeBuffer(uniforms,336,new Uint32Array([+dark]));
  for(let i=0;i<12;i++){
    if(i>=6&&i<=10&&!pipe.mercury.secondary)continue;
    const t=textures.get(i===11&&!dark?0:i);
    check(t?.kind==='texture'&&t.samples===1&&t.mips>=1&&!t.volume&&(t.slices??1)===1&&
      t.handle!==render.target.handle&&!t.alphaOnly,'Mercury texture '+i);
    if(!render.inputs.has(t))render.sync(t,false);
    render.inputs.add(t);
    bind(7+i,gpuView(t));
  }
}
