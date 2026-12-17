from pathlib import Path
p=Path("metal-bridge/src/lib.rs")
s=p.read_text()
s=s.replace('                (Texture(t), 24)', '                (ColorInput{index:AbiInt::Const(1),raster_order_group:None},37)=>{},\n                (Texture(t), 24)')
s=s.replace('0 | 10 | 11 | 36)','0 | 10 | 11 | 36 | 37)').replace('a11:vec4f,a36:vec4f)','a11:vec4f,a36:vec4f,a37:vec4f)')
s=s.replace('        Ok((code, bindings))','''        if self.fixed&&!self.vertex&&self.e.ep.params.iter().any(|p|p.param==37){bindings|=1<<24;}
        Ok((code, bindings))''')
p.write_text(s)
p=Path("app/metal-pipeline.mjs")
s=p.read_text().replace('colorPrelude=(textured,fetchColor)', 'colorPrelude=(textured,fetchColor,readMask)').replace('colorPrelude(textured,fetchColor)','colorPrelude(textured,fetchColor,readMask)').replace('fixedBytes=frag.resources>>>8,','fixedBytes=(frag.resources>>>8)&65535,readMask=!!(frag.resources&0x1000000),')
s=s.replace("@group(0) @binding(7) var auxSampler:sampler;", "@group(0) @binding(7) var auxSampler:sampler;\n@group(0) @binding(8) var maskTexture:texture_2d<f32>;")
s=s.replace("  return ${textured?'airTextured","  let mask=${readMask?'quantizeToF16(textureLoad(maskTexture,vec2i(v.position.xy),0))':'vec4f(0)'};\n  return ${textured?'airTextured").replace('v.position,background)','v.position,background,mask)')
s=s.replace('fixed,fixedBytes,uvMatrix,','fixed,fixedBytes,readMask,uvMatrix,')
p.write_text(s)
p=Path("app/metal-render.mjs")
s=p.read_text().replace('      if(pipe.aux){','''      if(pipe.readMask){
        const mask=this.colors[1];
        check(!pipe.slot&&mask?.t.samples===1&&mask.t.width===this.target.width&&mask.t.height===this.target.height,'mask attachment');
        entries.push({binding:8,resource:gpuView(mask.t,0,1,mask.slice)});
      }
      if(pipe.aux){''')
s=s.replace('this.colors[d.pipe.slot]===entry','this.colors[d.pipe.slot]===entry||d.pipe.readMask&&this.colors[1]===entry')
p.write_text(s)
