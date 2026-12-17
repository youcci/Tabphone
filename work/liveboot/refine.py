p='app/metal-pipeline.mjs'
s=open(p).read().replace('    // The specialized program must only export color zero.', '    // The specialized program must only export the selected attachment.')
s=s.replace('    const fixedBytes=(frag.resources>>>8)&511,colorBytes=((frag.resources>>>17)&127)*8,gamma=!!(frag.resources&0x20000000);','''    // fixed_bindings encodes buffer 1 in bytes (bits 8..16) and buffer
    // 4 in half4 vectors (bits 17..23). Only snapshot live AIR loads.
    const fixedBytes=(frag.resources>>>8)&511,colorBytes=((frag.resources>>>17)&127)*8;
    const gamma=!!(frag.resources&0x20000000);''')
a=s.index("      const module=gpu.createShaderModule({label:maps?")
b=s.index('      descriptor=',a)
s=s[:a]+'''      const prelude=path?'':material?materialPrelude(standard,material):
        brim?brimPrelude(brim):blur?blurPrelude(standard,blur):
        maps?mapPrelude(maps):siri?siriPrelude(siri):luma?lumaPrelude:
        fixed?colorPrelude(textured,fetchColor,readMask,compact,colorBytes,perspective?'perspective':'linear'):
        glassPrelude(glass.analytic);
      const module=gpu.createShaderModule({
        label:maps?'Guest VectorKit':siri?'Guest SiriUICore':'Guest QuartzCore',
        code:prelude+vert.code+frag.code});
'''+s[b:]
a=s.index("    cmd.objects.set(id,{kind:'pipeline'")
b=s.index('    cmd.log(',a)
s=s[:a]+'''    cmd.objects.set(id,{kind:'pipeline',size:0,pipeline:handle,bindings,buffers,format,path,slot,
      glassProgram:glass?fs:null,analytic:glass?.analytic,halfGlass:glass?.half,foreground:glass?.foreground,
      fixed,fixedBytes,colorBytes,gamma,readMask,uvMatrix,dualUV:!!(vert.resources&0x2000000),
      sampled,lodBias,fetchColor,noiseScale,noise,aux:!!(frag.resources&64),
      secondSampler:!!(frag.resources&0x4000000),secondBias:!!(frag.resources&0x8000000),
      luma,siri,maps,spline,blur,brim,material,descriptor,depthFormat,samples,variants:new Map()});
'''+s[b:]
open(p,'w').write(s)
p='app/metal-render.mjs'
s=open(p).read().replace('    // Accepted shaders export color zero. Apply clear/store/resolve for\n    // other, write-masked attachment slots in their own passes.', '''    // A draw can write one color slot. QuartzCore clears and populates
    // the auxiliary mask separately before using it as a color input.''')
open(p,'w').write(s)
p='metal-bridge/src/lib.rs'
s=open(p).read().replace('    // 118..138 evaluate the signed distance field in the shader.','''    // 118..138 evaluate the signed distance field in the shader.
    // 138..141 lower imageblock passes, 141..143 clear path rectangles,
    // 143..145 sum luminance in two threadgroup reductions.''')
s=s.replace('        if self.fixed {\n            code.push_str("let infinityBits=31744u;\\n");\n        }','''        if self.fixed {
            code.push_str("let infinityBits=31744u;\\n");
        }''')
open(p,'w').write(s)
