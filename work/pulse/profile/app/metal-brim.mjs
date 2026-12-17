import {check} from './metal-wire.mjs';
import {sampledView} from './metal-view.mjs';

export function brimProfile(vs,fs){
  if(vs==='std_vert1_lph'&&fs==='brim_init_lph')return 111;
  if(vs==='variable_blur_vert_lph'){
    if(fs==='brim_jump_lph')return 112;
    if(fs==='brim_outline_lph')return 113;
  }
  return 0;
}

// Nearest clamp-to-zero includes a transparent border. WebGPU samplers
// only expose clamp-to-edge, so test coordinates before each textureLoad.
export function brimPrelude(profile){
  const init=profile===111;
  return `
struct AirVertex {
  @builtin(position) position:vec4f,
  ${init?'@location(0) color:vec4f, @location(1) uv:vec2f,':'@location(0) uv:vec2f, @location(1) sdf:vec2f,'}
}
@group(0) @binding(0) var<uniform> metalData:array<vec4u,29>;
@group(0) @binding(1) var maskTexture:texture_2d<f32>;
@group(0) @binding(2) var sourceTexture:texture_2d<u32>;
fn maskRead(p:vec2i)->vec4f {
  if(any(vec2u(p)>=textureDimensions(maskTexture))){return vec4f(0);}
  return textureLoad(maskTexture,p,0);
}
fn maskAt(uv:vec2f,step:vec2i)->vec4f {
  return maskRead(vec2i(floor(uv*vec2f(textureDimensions(maskTexture))))+step);
}
fn coordRead(p:vec2i)->vec4u {
  if(any(vec2u(p)>=textureDimensions(sourceTexture))){return vec4u(0);}
  return textureLoad(sourceTexture,p,0);
}
@vertex fn vs(@location(0) p:vec4f,@location(1) uv:vec2f,${init?'@location(3) c:vec4f':'@location(2) sdf:vec2f'})->AirVertex {
  return airVertex(p,uv,${init?'quantizeToF16(c)':'sdf'});
}
@fragment fn fs(v:AirVertex)->@location(0) ${profile===113?'vec4f':'vec2u'} {
  return airBrim(v.position,${init?'v.color,v.uv':'v.uv,v.sdf'});
}
`;
}

export function brimBindings(render,profile,entries,copy){
  const init=profile===111;
  const bind=(binding,t)=>{
    check(t?.kind==='texture'&&!t.packed&&!t.volume&&!t.aspect&&t.slices===1&&t.samples===1&&
      t.handle!==render.target.handle,'outline texture');
    if(!render.inputs.has(t))render.sync(t,false);
    render.inputs.add(t);
    entries.push({binding,resource:sampledView(render,t)});
  };
  const mask=render.textures.get(init?3:4);
  check(mask?.glass||mask?.alphaOnly,'outline mask format');
  bind(1,mask);
  if(!init){
    const coords=render.textures.get(3);
    check(['rg16uint','rg32uint'].includes(coords?.format),'outline coordinates');
    bind(2,coords);
  }
  copy(render.vertex,3,432,init?16:32);
  copy(render.fragment,1,0,init?2:profile===112?6:32);
  if(profile===113)copy(render.fragment,6,96,2);
}
