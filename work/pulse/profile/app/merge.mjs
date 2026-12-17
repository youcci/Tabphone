// One dispatch covers every signed 16-bit depth and every pair of
// signed 8-bit normal components. The caller supplies the guest scale.
// All nonzero half results here are normal, and each binary32 product
// and sum is exact before rounding. Keep the rounding points visible.
export const mergeShader=`
@group(0) @binding(0) var<storage,read> scale: array<f32>;
@group(0) @binding(1) var<storage,read_write> table: array<vec4u>;
fn h(x:f32)->f32{
  let bits=bitcast<u32>(x);
  return bitcast<f32>((bits+4095u+((bits>>13u)&1u))&0xffffe000u);
}
fn component(x:f32)->u32{
  return u32(i32(clamp(h(x*127.0),-128.0,127.0)))&255u;
}
@compute @workgroup_size(128)
fn mergeTable(@builtin(global_invocation_id) id:vec3u){
  let i=id.x;
  if(i>=arrayLength(&table)){return;}
  let k=scale[0];
  let d=h(h(f32(i32(i<<16u)>>16u))*k);
  let u=h(f32(i32(i<<24u)>>24u)*k);
  let v=h(f32(i32(i<<16u)>>24u)*k);
  let diff=h(v-u);
  let z=u32(i32(clamp(h(d*127.0),-32768.0,32767.0)))&65535u;
  let packed=z|(component(u)<<16u)|(component(h(u+diff))<<24u);
  table[i]=vec4u(bitcast<u32>(d),bitcast<u32>(h(u*v)),bitcast<u32>(diff),packed);
}`;
