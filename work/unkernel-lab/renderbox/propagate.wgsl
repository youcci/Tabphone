// SPDX-License-Identifier: GPL-3.0-or-later
@fragment fn fs(@builtin(position) pos:vec4f)->@location(0) vec2f {
  let r=region(pos.xy);
  let neighbors=array<vec2f,8>(vec2f(0,-1),vec2f(-1,0),vec2f(1,0),vec2f(0,1),
    vec2f(-1,-1),vec2f(1,-1),vec2f(-1,1),vec2f(1,1));
  var best=vec2f(pixel(r.p).xy);
  var dist=dot(best,best);
  for(var i=0u;i<8u;i++){
    let d=neighbors[i]*r.delta;
    if(inside(r,d)){
      let v=vec2f(pixel(r.p+d).xy)+d;
      let d2=dot(v,v);
      if(d2<dist){best=v;dist=d2;}
    }
  }
  if(project && dist<4.0){
    let edge=vec2f(pixel(r.p+best).xy);
    let len2=dot(edge,edge);
    if(len2>0.0){
      let dir=edge*inverseSqrt(len2);
      let tangent=vec2f(-dir.y,dir.x);
      let correction=dot(-best,tangent);
      if(abs(correction)<1.0){best=fma(tangent,vec2f(correction),best);}
    }
  }
  return vec2f(vec2h(best));
}
