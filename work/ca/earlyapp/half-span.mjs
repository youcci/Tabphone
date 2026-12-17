// Four RGBA texels of 16-bit components and two 8-bit filter weights.
// Like the ARM64 routine, quantize to bytes before interpolation. The
// extra mantissa bits repeat the top bits of the original fraction.
export const halfSpanShader=`
@group(0) @binding(0) var<storage, read> pair: array<u32>;
@group(0) @binding(1) var<storage, read_write> dst: array<u32>;
fn color(j:u32)->vec4i{
  let h=vec4u(pair[j+1u]&65535u,pair[j]>>16u,pair[j]&65535u,pair[j+1u]>>16u);
  let e=(h>>vec4u(10))&vec4u(31);
  let f=h&vec4u(1023);
  let sig=vec4u(8388608)|(f<<vec4u(13))|(f<<vec4u(3))|(f>>vec4u(7));
  let shift=vec4u(37)-clamp(e,vec4u(6),vec4u(14));
  let doubled=(sig*255u)>>shift;
  var c=(doubled+vec4u(1))>>vec4u(1);
  // One finite input rounds up at the guest's single-precision FMA.
  c=select(c,vec4u(213),h==vec4u(0x3aaau));
  c=select(c,vec4u(255),e>=vec4u(15));
  c=select(c,vec4u(0),e<vec4u(6));
  return vec4i(select(c,vec4u(0),h>=vec4u(32768)));
}
fn mix8(a:vec4i,b:vec4i,w:i32)->vec4i {
  return a+(((b-a)*w+vec4i(128))>>vec4u(8));
}
@compute @workgroup_size(128)
fn sampleHalf(@builtin(global_invocation_id) id:vec3u){
  if(id.x>=arrayLength(&dst)){return;}
  let j=id.x*9u;
  let frac=pair[j+8u];
  let fy=i32(frac>>8u);
  let l=mix8(color(j),color(j+4u),fy);
  let r=mix8(color(j+2u),color(j+6u),fy);
  let c=vec4u(mix8(l,r,i32(frac&255u)));
  dst[id.x]=c.x|(c.y<<8u)|(c.z<<16u)|(c.w<<24u);
}`;
