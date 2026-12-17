// VectorKit's vertex descriptor specifies the position and optional UV stream.
// The offsets below mirror the checked AIR layouts in maps.rs.
import {check} from './metal-wire.mjs';
import {gpuView} from './metal-view.mjs';

export function mapProfile(vs,fs){
  if(vs==='Clear::clear_vertex'&&fs==='Clear::clear_fragment')return 74;
  if(vs==='Grid::grid_vertex'&&fs==='Grid::grid_fragment')return 76;
  if(vs==='ImageCopy::imageCopy_vertex'&&fs==='ImageCopy::imageCopy_fragment')return 78;
  return 0;
}
export function mapPrelude(profile){
  const grid=profile===76,image=profile===78;
  return `
struct AirVertex {
  @builtin(position) f0:vec4f,
  ${image?'@location(0) f1:vec2f':grid?'@location(0) f1:vec4f':''}
}
@group(0) @binding(0) var<uniform> metalData:array<vec4u,${grid?46:4}>;
@group(0) @binding(1) var sourceTexture:texture_2d<f32>;
@group(0) @binding(2) var imageSampler:sampler;
@vertex fn vs(@location(0) p:${grid?'vec4f':'vec2f'}${image?',@location(1) uv:vec2f':''})->AirVertex {
  return airVertex(p${image?',uv':''});
}
@fragment fn fs(v:AirVertex)->@location(0) vec4f {
  return airFragment(v.f0${grid||image?',v.f1':''});
}
`;
}
export function mapBindings(render,pipe,entries,copy){
  const {vertex,fragment}=render;
  if(pipe.maps===74){
    copy(vertex,1,0,32);copy(fragment,1,32,32);
  }else if(pipe.maps===76){
    copy(vertex,1,0,80);copy(vertex,3,80,80);copy(vertex,4,160,64);
    copy(fragment,0,224,80);copy(fragment,1,304,64);
    if(pipe.spline)copy(vertex,2,368,368);
  }else{
    const t=render.textures.get(0),sampler=render.samplers.get(0);
    check(sampler?.kind==='sampler'&&sampler.normalized&&t?.kind==='texture'&&!t.packed&&!t.volume&&
      t.slices===1&&t.samples===1&&t!==render.target,'image copy resources');
    if(!render.inputs.has(t))render.sync(t,false);
    render.inputs.add(t);
    entries.push({binding:1,resource:gpuView(t)},{binding:2,resource:sampler.state});
  }
}
