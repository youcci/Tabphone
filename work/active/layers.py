from pathlib import Path
src=Path('app')
base=Path('active/base')
s=(base/'layers.mjs').read_text()
s=s.replace('  // The outgoing window can already occupy only part of the last swap.', '''  // Source window center, scale and background scale. A zero background
  // scale means that the entire source is covered by the window.''')
a=s.index('@fragment fn fragment')
s=s[:a]+'''// Two columns, one per edge. Each row serves every layer frame until
// the next swap. Include the extra vertical range for scales down to 0.8.
@fragment fn edges(in: Vertex) -> @location(0) vec4f {
  let y=(in.uv.y-0.5)*1.25+0.5;
  var sum=vec3f(0);
  for(var i=0;i<12;i++){
    let row=y+(f32(i)-5.5)*0.024;
    let x=0.01+fract(f32(i)*0.618)*0.047;
    sum+=pixel(vec2f(select(x,1.0-x,in.uv.x>0.5),row));
  }
  return vec4f(sum/12.0,1.0);
}
@group(0) @binding(3) var borders: texture_2d<f32>;
fn background(uv:vec2f)->vec3f {
  // A partial app surface can already expose the real background on
  // this swap. Move that plane with its own Core Animation transform.
  let center=(uv-0.5)/g.scene.x;
  let src=center*g.origin.w+0.5;
  let outside=abs(src-g.origin.xy)-g.origin.z*0.5;
  let distance=max(outside.x,outside.y*g.scene.z);
  let onScreen=all(src>=vec2f(0))&&all(src<=vec2f(1));
  let exposed=select(0.0,smoothstep(0.004,0.026,distance),g.origin.w>0.0&&onScreen);
  if(exposed>=1.0){return pixel(src);}
  // Pixels behind the source window are unavailable. Fill only those
  // areas from the current swap's filtered edges.
  let coord=vec2f(0.25+0.5*smoothstep(-0.5,0.5,center.x),0.5+center.y*0.8);
  let fill=textureSampleLevel(borders,linearSampler,coord,0).rgb*0.612+vec3f(0.027,0.03,0.038);
  if(exposed<=0.0){return fill;}
  return mix(fill,pixel(src),exposed);
}
'''+s[a:]
a=s.index('  // Diffuse the edges')
b=s.index('}`;'.replace('\\',''),a)
s=s[:a]+'''  return vec4f(mix(background(in.uv),foreground,cover),1);
'''+s[b:]
a=s.index('    device.createRenderPipelineAsync')
b=s.index('    this.frames=0;',a)
s=s[:a]+'''    const pipeline=(entryPoint,format)=>device.createRenderPipelineAsync({
      layout:'auto',vertex:{module,entryPoint:'vertex'},
      fragment:{module,entryPoint,targets:[{format}]}
    });
    Promise.all([pipeline('edges','rgba16float'),pipeline('fragment',format)])
      .then(([edges,main])=>{this.edges=edges;this.pipeline=main;})
      .catch(()=>{this.pipeline=null;});
'''+s[b:]
s=s.replace('    this.raf=null;\n    this.current=', '''    this.raf=null;
    this.borders?.destroy();
    this.borders=this.filter=null;
    this.current=''')
s=s.replace('move({expanding,values,cancel,origin,velocity,seconds,radius})','move({expanding,values,cancel,origin,velocity,seconds,radius,backgroundOrigin})')
s=s.replace('      this.origin=origin;','''      const exposed=!expanding&&origin[2]>0&&origin[2]<1&&backgroundOrigin>=0.8&&backgroundOrigin<=1.05;
      this.origin=[...origin,exposed?backgroundOrigin:0];''')
a=s.index('      this.bind=d.device.createBindGroup')
b=s.index('      d.canvas.dataset.transition',a)
s=s[:a]+'''      const source=[{binding:0,resource:d.texture.createView()},{binding:1,resource:d.sampler}];
      this.borders=d.device.createTexture({label:'Layer edges',size:[2,640],format:'rgba16float',
        usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
      this.filter=d.device.createBindGroup({layout:this.edges.getBindGroupLayout(0),entries:source});
      this.bind=d.device.createBindGroup({layout:this.pipeline.getBindGroupLayout(0),
        entries:[...source,{binding:2,resource:{buffer:this.params}},{binding:3,resource:this.borders.createView()}]});
'''+s[b:]
s=s.replace('  encode(pass){','''  prepare(encoder){
    if(!this.filter)return;
    const pass=encoder.beginRenderPass({label:'Filter current swap edges',colorAttachments:[{
      view:this.borders.createView(),loadOp:'clear',storeOp:'store',clearValue:[0,0,0,1]
    }]});
    pass.setPipeline(this.edges);
    pass.setBindGroup(0,this.filter);
    pass.draw(3);
    pass.end();
    this.filter=null;
  }
  encode(pass){''').replace('...this.origin,0]', '...this.origin]')
(src/'layers.mjs').write_text(s)
s=(base/'display.mjs').read_text().replace('      const pass = encoder.beginRenderPass','      if(this.layers?.current)this.layers.prepare(encoder);\n      const pass = encoder.beginRenderPass')
(src/'display.mjs').write_text(s)
s=(base/'motion.mjs').read_text().replace('        a.origin=[x,y,scale];','        a.origin=[x,y,scale];\n        a.backgroundOrigin=this.previous[4];')
s=s.replace('this.active={win,background,origin,alpha:1};','this.active={win,background,origin,alpha:1,backgroundOrigin:win.full?0:background[SCALE].value[0]};')
s=s.replace('expanding:win.full,values,origin,velocity,radius};','expanding:win.full,values,origin,velocity,radius,backgroundOrigin:this.active.backgroundOrigin};')
(src/'motion.mjs').write_text(s)
