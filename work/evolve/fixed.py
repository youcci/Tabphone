from pathlib import Path
p=Path('metal-bridge/src/lib.rs')
s=p.read_text().replace('MPSImage filters and 64..74 cover the SiriUICore stages.', 'MPSImage filters, 64..74 cover SiriUICore, and 74..80 cover VectorKit.')
s=s.replace('Result<(String, bool)>','Result<(String, u32)>').replace('    .map(|code| (code, textured))\n','\n')
s=s.replace('if !color || sampled != if textured { 15 } else { 0 } {','''// QuartzCore specializes the UV, LOD bias and sampled image independently.
        // Presence in the ABI does not imply a load in the specialized body.
        // Require a matched texture/sampler and validate every use below.
        if !color || (sampled & 1 != 0) != textured || !matches!(sampled & 12, 0 | 12) {''')
s=s.replace('Value::Arg(a) if self.textured && !self.vertex && a.index() == 15', 'Value::Arg(a) if self.fixed && !self.vertex && a.index() == 15')
s=s.replace('fn emit(mut self, b: &Body) -> Result<String> {','''fn emit(mut self, b: &Body) -> Result<(String, u32)> {
        // Bit zero identifies the UV varying. Bits 1 and 2 are the actual
        // sampled image and LOD reads in reachable fragment blocks.
        let mut bindings=u32::from(self.textured);''')
s=s.replace('I::Load { ptr, .. } => self.load(inst.ty, *ptr)?,','''I::Load { ptr, .. } => {
                        if self.fixed && !self.vertex && matches!(ptr,Value::Arg(a) if a.index()==15) {
                            bindings|=4;
                        }
                        self.load(inst.ty, *ptr)?
                    },''')
s=s.replace('I::Call(c) => self.call(c)?,','''I::Call(c) => {
                        if self.fixed && matches!(&c.callee,Callee::Air{op:A::Texture(t),..} if matches!(t.op,TexOp::Sample{..})){
                            bindings|=2;
                        }
                        self.call(c)?
                    },''')
s=s.replace('        Ok(code)\n    }\n}\n\nfn order','        Ok((code,bindings))\n    }\n}\n\nfn order')
s=s.replace('static OUTPUT: Mutex<(String, bool)> = Mutex::new((String::new(), false));','static OUTPUT: Mutex<(String, u32)> = Mutex::new((String::new(), 0));').replace('*out = (String::new(), false);','*out = (String::new(), 0);').replace('*out = (e.to_string(), false);','*out = (e.to_string(), 0);')
s=s.replace('pub extern "C" fn textured_stage() -> bool {\n    OUTPUT.lock().unwrap().1','''pub extern "C" fn textured_stage() -> bool {
    OUTPUT.lock().unwrap().1&1!=0
}
#[unsafe(no_mangle)]
pub extern "C" fn fixed_bindings() -> u32 {
    OUTPUT.lock().unwrap().1''')
p.write_text(s)
p=Path('app/metal-pipeline.mjs')
s=p.read_text().replace('const stage={code,textured:!!api.textured_stage()};','const stage={code,textured:!!api.textured_stage(),resources:profile===10?api.fixed_bindings():0};')
s=s.replace("check(textured===vert.textured,'mismatched stage varyings');","""check(!textured||vert.textured,'mismatched stage varyings');
    const uvMatrix=vert.textured,sampled=!!(frag.resources&2),lodBias=!!(frag.resources&4);""").replace('fixed,textured,luma,siri,maps,spline,','fixed,uvMatrix,sampled,lodBias,luma,siri,maps,spline,').replace("+fs+(textured?", "+fs+(sampled?")
p.write_text(s)
p=Path('app/metal-render.mjs')
s=p.read_text().replace('    }else if(pipe.textured){','''    }else if(pipe.fixed){
      if(pipe.uvMatrix)copy(this.vertex,3,432,16);
      if(pipe.lodBias)copy(this.fragment,2,0,4);
      if(pipe.sampled){''')
start=s.index('      const sampler=this.samplers.get(0);',s.index('    }else if(pipe.fixed){'))
end=s.index('    }else if(!pipe.fixed){',start)
section=s[start:end].replace('      copy(this.vertex,3,432,16);\n      copy(this.fragment,2,0,4);\n','')
s=s[:start]+''.join('  '+line+'\n' for line in section.splitlines())+'      }\n    }else{\n'+s[end+len('    }else if(!pipe.fixed){\n'):]
p.write_text(s)
