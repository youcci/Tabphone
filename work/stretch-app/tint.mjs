// BGRA8 QuartzCore color transform. Use Q21 rather than relying on a
// device-specific floating-point contraction mode. The CPU resolves
// uncertain colors with the guest's sequence of single-precision FMAs.
export const tintShader=`
@group(0) @binding(0) var<storage, read> data:array<u32>;
@group(0) @binding(1) var<storage, read_write> dst:array<u32>;
const one=2097152u;
fn column(i:u32)->vec4i {
  return bitcast<vec4i>(vec4u(data[i],data[i+1u],data[i+2u],data[i+3u]));
}
// floor(abs(x*y)/2^21), clamped. Split at bit 12 to fit 32-bit lanes.
fn premultiply(x:i32, y:i32)->u32 {
  if ((x<0)!=(y<0)) {return 0u;}
  let a=u32(abs(x));
  let b=u32(abs(y));
  let hi=a>>12u;
  let lo=a&4095u;
  let h=b>>12u;
  let l=b&4095u;
  let product=((hi*h)<<3u)+((hi*l+lo*h+((lo*l)>>12u))>>9u);
  return min(one,product);
}
@compute @workgroup_size(128)
fn tint(@builtin(global_invocation_id) id:vec3u) {
  let n=arrayLength(&dst)/2u;
  let i=id.x;
  if(i>=n){return;}
  let p=data[20u+i];
  let a=i32(p>>24u);
  let rgb=vec3i((vec3u(p)>>vec3u(16,8,0))&vec3u(255));
  dst[i]=0u;
  dst[n+i]=0u;
  if(a==0){return;}
  if(any(rgb>vec3i(a))){dst[n+i]=1u;return;}
  var t=column(16u);
  t+=(column(0u)*rgb.r)/vec4i(a);
  t+=(column(4u)*rgb.g)/vec4i(a);
  t+=(column(8u)*rgb.b)/vec4i(a);
  t+=(column(12u)*a)/vec4i(255);
  let values=vec4u(premultiply(t.z,t.w),premultiply(t.y,t.w),
                   premultiply(t.x,t.w),u32(clamp(t.w,0,i32(one))));
  let scaled=values*255u;
  // Each validated column contribution has at most 1.5 Q21 units
  // of error. With row L1 <= 4, including the bias, the four guest
  // roundings, the reciprocal and final multiply, the byte error
  // stays under 1/32. Send every possible half-way tie back to Wasm.
  let frac=vec4i(scaled&vec4u(one-1u));
  if(any(abs(frac-vec4i(i32(one/2u)))<=vec4i(i32(one/32u)))) {
    dst[n+i]=1u;return;
  }
  let bytes=(scaled+vec4u(one/2u))>>vec4u(21);
  dst[i]=bytes.x|(bytes.y<<8u)|(bytes.z<<16u)|(bytes.w<<24u);
}`;
