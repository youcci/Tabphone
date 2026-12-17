import {check} from './metal-wire.mjs';
import {sampledView} from './metal-view.mjs';

// Match the order of the fragment profiles in metal-bridge/src/blur.rs.
export const blurFunctions=[
  'downsample_4_frag_lph','downsample_6_frag_lph','downsample_8_frag_lph',
  'downsample_blur_2_frag_lph','downsample_blur_4_frag_lph',
  ...[7,11,15,19,23,27].map(n=>'narrow_blur_'+n+'_frag_lph')
];
export const alphaFunctions=['alpha_threshold_lph','alpha_smooth_threshold_lph'];
export function blurProfile(vs,fs){
  if(vs==='upsample_vert_lph'&&fs==='upsample_frag_lph')return 93;
  if(vs!=='downsample_blur_vert_lph'&&vs!=='std_vert1_lph')return 0;
  if(fs==='single_pass_blur_3_lph')return vs==='downsample_blur_vert_lph'?149:0;
  const a=alphaFunctions.indexOf(fs);
  if(a>=0)return 94+a;
  const i=blurFunctions.indexOf(fs);
  return i<0?0:81+i;
}
export function blurPrelude(standard,profile){
  const up=profile===93;
  return `
struct AirVertex {
  ${up?'@builtin(position) f0:vec4f, @location(0) f1:vec4f, @location(1) f2:vec2f, @location(2) f3:vec2f,':'@builtin(position) position:vec4f, @location(0) uv:vec2f,'}
  ${standard?'@location(1) color:vec4f,':''}
}
@group(0) @binding(0) var<uniform> metalData:array<vec4u,29>;
@group(0) @binding(1) var sourceTexture:texture_2d<f32>;
@group(0) @binding(2) var imageSampler:sampler;
@vertex fn vs(@location(0) p:vec4f,@location(1) uv:vec2f,@location(3) c:vec4f)->AirVertex {
  return airVertex(p,uv,quantizeToF16(c));
}
@fragment fn fs(v:AirVertex)->@location(0) vec4f {
  return airBlur(${up?'v.f0,v.f1,v.f2,v.f3':'v.position,v.uv'});
}
`;
}
export const alphaBlur=profile=>profile===94||profile===95;
export function blurBindings(render,pipe,entries,copy){
  const t=render.textures.get(3),{cmd}=render;
  // The alpha AIR programs carry their own linear edge sampler with no mip filtering.
  const sampler=alphaBlur(pipe.blur)?{kind:'sampler',normalized:true,state:cmd.alphaSampler??=
    cmd.gpu.createSampler({minFilter:'linear',magFilter:'linear',lodMaxClamp:0})}:render.samplers.get(0);
  check(t?.kind==='texture'&&!t.packed&&!t.volume&&!t.aspect&&t.slices===1&&t.samples===1&&
    t.handle!==render.target.handle&&sampler?.kind==='sampler'&&sampler.normalized,'blur inputs');
  if(!render.inputs.has(t))render.sync(t,false);
  render.inputs.add(t);
  copy(render.vertex,3,432,16);
  if(pipe.blur===93)copy(render.vertex,5,448,8);
  else if(alphaBlur(pipe.blur))copy(render.fragment,1,0,pipe.blur===94?24:16);
  else copy(render.fragment,1,0,pipe.blur<86?80:88);
  copy(render.fragment,6,96,2);
  entries.push({binding:1,resource:sampledView(render,t)},{binding:2,resource:sampler.state});
}
