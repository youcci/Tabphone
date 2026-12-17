import {check} from './metal-wire.mjs';
import {sampledView} from './metal-view.mjs';

export const materialFunctions=[
  'home_affordance_base_lph','variable_blur_downsample_frag_lph',
  'variable_blur_clamp_downsample_frag_lph','variable_blur_frag_lph','displacement_map_lph'
];
export function materialProfile(vs,fs){
  const n=materialFunctions.indexOf(fs);
  if(n<0)return 0;
  if(n===0)return vs==='std_vert1_lph'?114:0;
  if(n===3||n===4)return vs==='variable_blur_vert_lph'?(n===3?117:148):0;
  return vs==='downsample_blur_vert_lph'||vs==='std_vert1_lph'?114+n:0;
}

// Metal's linear clamp-to-zero includes transparent border texels in
// the interpolation. Clamping a sample to the nearest edge changes alpha.
const zeroFilter=`
fn textureLevel(uv:vec2f)->f32{
  let p=uv*vec2f(textureDimensions(sourceTexture));
  let dx=dpdx(p); let dy=dpdy(p);
  return 0.5*log2(max(1.0,max(dot(dx,dx),dot(dy,dy))));
}
fn texel(p:vec2i,l:u32)->vec4f{
  if(any(vec2u(p)>=textureDimensions(sourceTexture,l))){return vec4f(0);}
  return textureLoad(sourceTexture,p,l);
}
fn zeroSample(uv:vec2f,lod:f32)->vec4f{
  let l=min(u32(floor(lod+0.5)),textureNumLevels(sourceTexture)-1u);
  let p=uv*vec2f(textureDimensions(sourceTexture,l))-0.5;
  let q=vec2i(floor(p)); let t=fract(p);
  return mix(mix(texel(q,l),texel(q+vec2i(1,0),l),t.x),
    mix(texel(q+vec2i(0,1),l),texel(q+vec2i(1),l),t.x),t.y);
}
`;
export function materialPrelude(standard,profile){
  const variable=profile===117||profile===148;
  return `
struct AirVertex {
  @builtin(position) position:vec4f,
  @location(0) uv:vec2f,
  ${variable?'@location(1) sdf:vec2f,':standard?'@location(1) color:vec4f,':''}
}
@group(0) @binding(0) var<uniform> metalData:array<vec4u,29>;
@group(0) @binding(1) var sourceTexture:texture_2d<f32>;
@group(0) @binding(2) var auxTexture:texture_2d<f32>;
@group(0) @binding(3) var edgeSampler:sampler;
@group(0) @binding(4) var mipSampler:sampler;
@group(0) @binding(5) var noiseTexture:texture_2d<f32>;
@group(0) @binding(6) var noiseSampler:sampler;
${profile===115||profile===116?zeroFilter:''}
@vertex fn vs(@location(0) p:vec4f,@location(1) uv:vec2f,${variable?'@location(2) sdf:vec2f':'@location(3) c:vec4f'})->AirVertex {
  return airVertex(p,uv,${variable?'sdf':'quantizeToF16(c)'});
}
@fragment fn fs(v:AirVertex)->@location(0) vec4f {
  return airMaterial(v.position,${variable?'v.uv,v.sdf':profile===114?'v.color,v.uv':'v.uv'});
}
`;
}

export function materialBindings(render,profile,entries,copy){
  const {cmd}=render;
  function texture(binding,slot){
    const t=render.textures.get(slot);
    check(t?.kind==='texture'&&(t.glass||['r8unorm','r16float','rg8unorm','rg16float'].includes(t.format))&&
      !t.volume&&t.slices===1&&t.samples===1&&t.handle!==render.target.handle,'material texture '+slot);
    if(!render.inputs.has(t))render.sync(t,false);
    render.inputs.add(t);
    entries.push({binding,resource:sampledView(render,t)});
  }
  copy(render.vertex,3,432,profile===117||profile===148?32:16);
  copy(render.fragment,1,0,profile===114?16:profile===117?64:32);
  texture(1,3);
  if(profile===115||profile===116)return;
  texture(2,4);
  const linear={minFilter:'linear',magFilter:'linear'};
  entries.push({binding:3,resource:cmd.edgeSampler??=cmd.gpu.createSampler(linear)});
  if(profile===148)copy(render.fragment,6,96,2);
  if(profile===117){
    copy(render.fragment,5,80,2);
    copy(render.fragment,6,96,2);
    texture(5,9);
    entries.push({binding:4,resource:cmd.glassSampler??=cmd.gpu.createSampler({...linear,mipmapFilter:'linear'})},
      {binding:6,resource:cmd.noiseSampler??=cmd.gpu.createSampler({addressModeU:'repeat',addressModeV:'repeat'})});
  }
}
