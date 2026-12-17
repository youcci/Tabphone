p='metal-bridge/src/lib.rs'
s=open(p).read().replace('let textured = fixed && e.ep.params.iter().any(|p| p.param == 6);','let textured = fixed && e.ep.params.iter().any(|p| p.param == 6 || (profile==10 && p.param==1));')
s=s.replace('fn check_fixed(','''fn perspective(e:&air::Entry,vertex:bool)->bool {
    if vertex { e.ep.outputs.iter().any(|o|o.field==6) }
    else { e.ep.params.iter().any(|p|p.param==5) }
}
fn check_fixed(''')
s=s.replace('let outputs = &e.ep.outputs;\n    if vertex {','''let outputs = &e.ep.outputs;
    let per=perspective(e,vertex);
    let (uv,uv1,color_name)=if per {("texcoord0A_per","texcoord1A_per","color_per")}else{("texcoord0A_lin","texcoord1A_lin","color_lin")};
    if vertex {''',1)
i=s.index('        let compact = !textured')
j=s.index('                (Buffer(b), 18)',i)
a=s[i:j].replace('o.field == 9','o.field == if per {3} else {9}').replace('o.field != 8','o.field != if per {2} else {8}').replace('outputs[color_slot].field != 12','outputs[color_slot].field != if per {6} else {12}').replace('"texcoord1A_lin"','uv1').replace('"texcoord0A_lin"','uv').replace('"color_lin"','color_name')
for n in [10,7,6]:
 a=a.replace('(FragmentInput(v), '+str(n)+')','(FragmentInput(v), i) if i==if per {'+str(n-5)+'} else {'+str(n)+'} &&').replace('&&\n                    if ', '&&\n                    ')
a=a.replace('perspective: false','perspective: p').replace('}\n                    ) && p','} if p==per\n                    ) && p').replace('}\n                        )\n                        && p.name','} if p==per\n                        )\n                        && p.name')
s=s[:i]+a+s[j:]
s=s.replace('            Value::Arg(a) if self.siri && a.index() < 13', '''            Value::Arg(a) if self.fixed && !self.vertex && matches!(a.index(),1|2|5) && perspective(self.e,false) => Ok(format!("a{}",a.index()+5)),
            Value::Arg(a) if self.siri && a.index() < 13''')
s=s.replace('                            let active = match field {','''                            if !self.e.ep.outputs.iter().any(|o|o.field==field){continue;}
                            let active = match field {''').replace('8 if self.textured => "uv"','2 | 8 if self.textured => "uv"').replace('9 if self.textured => "uv1"','3 | 9 if self.textured => "uv1"').replace('12 => "color",','6 | 12 => "color",')
s=s.replace('self.e.ep.outputs.iter().any(|o| o.field == 9)', 'self.e.ep.outputs.iter().any(|o| matches!(o.field,3|9))')
s=s.replace('        bindings |= (u32::from(gamma)', '        if self.fixed && perspective(self.e,self.vertex){bindings|=1<<30;}\n        bindings |= (u32::from(gamma)')
open(p,'w').write(s)
p='app/metal-pipeline.mjs'
s=open(p).read()
i=s.index("const colorPrelude=")
j=s.index('// MTLPixelFormat',i)
s=s[:i]+s[i:j].replace('compact,colorBytes)=>','compact,colorBytes,interpolation)=>').replace('@interpolate(linear, center)','@interpolate(${interpolation}, center)')+s[j:]
s=s.replace('    const textured=frag.textured;', '''    const perspective=!!(frag.resources&0x40000000);
    if(fixed)check(perspective===!!(vert.resources&0x40000000),'mixed interpolation');
    const textured=frag.textured;''').replace('compact,colorBytes):glassPrelude',"compact,colorBytes,perspective?'perspective':'linear'):glassPrelude")
s=s.replace('format,path,slot,analytic:',"format,path,slot,glassProgram:glass?fs:null,analytic:")
open(p,'w').write(s)
p='app/metal-commands.mjs'
s=open(p).read().replace('const signals=new Map(),values=new Map();','const signals=new Map(),values=new Map(),glass=new Set();').replace('if(active===1)render.end();','''if(active===1){
            render.end();
            for(const {pipe} of render.draws)if(pipe.glassProgram)glass.add(pipe.glassProgram);
          }''').replace("      this.log('WebGPU completed '",'''      // Count glass only once the submitted draws and shared readbacks finish.
      if(glass.size){
        const programs=[...glass].join(', ');
        if(this.lastGlass!==programs)this.log('QuartzCore glass executed: '+programs);
        this.lastGlass=programs;
      }
      this.log('WebGPU completed \' ''').replace("this.log('WebGPU completed ' +", "this.log('WebGPU completed '+")
open(p,'w').write(s)
