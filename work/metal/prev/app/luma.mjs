// Compute every pair of integer blend weights once. The index is the
// source alpha above the eight-bit luma of the live background pixel.
export const lumaShader=`
@group(0) @binding(0) var<storage,read> params: array<u32>;
@group(0) @binding(1) var<storage,read_write> table: array<u32>;
fn curve(v:u32)->u32{
  return (v*v+v)>>8u;
}
@compute @workgroup_size(128)
fn lumaTable(@builtin(global_invocation_id) id:vec3u){
  let i=id.x;
  if(i>=arrayLength(&table)){return;}
  let coverage=curve(curve(i&255u))+1u;
  let inverse=params[0]-(((i>>8u)*coverage)>>8u);
  table[i]=coverage|(inverse<<16u);
}`;
