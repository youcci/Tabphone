from pathlib import Path
p=Path('app/metal-pipeline.mjs')
s=p.read_text()
a=s.index('    const vert=compile(');b=s.index('    const textured=frag.textured;',a)
s=s[:a]+'''    let vertexProfile=4,fragmentProfile=profile+5;
    if(maps||siri){
      vertexProfile=maps||siri;
      fragmentProfile=vertexProfile+1;
    }else if(blur){
      vertexProfile=standard?11:blur===93?92:80;
      fragmentProfile=blur;
    }else if(fixed||luma){
      vertexProfile=fixed?9:11;
      fragmentProfile=vertexProfile+1;
    }
    const vert=compile(api,cmd.objects.get(u64(v,24)),vertexProfile,vertexParams);
    const frag=compile(api,cmd.objects.get(u64(v,32)),fragmentProfile,params(72));
'''+s[b:]
p.write_text(s)
p=Path('app/metal-render.mjs')
s=p.read_text().replace('''      this.encoder.copyBufferToBuffer(this.get(id,at,n),at,uniforms,to,n);''','''      // A standalone half uses two guest bytes. Its backing allocation is
      // padded on the GPU, so the copy can cover a whole word.
      const bytes=n===2?4:n;
      check(!(at%4),'unaligned uniform');
      this.encoder.copyBufferToBuffer(this.get(id,at,n,false,n===2),at,uniforms,to,bytes);''')
p.write_text(s)
p=Path('app/metal-blur.mjs')
p.write_text(p.read_text().replace('copy(render.fragment,6,96,4);','copy(render.fragment,6,96,2);'))
p=Path('metal-bridge/src/lib.rs')
s=p.read_text().replace('MPSImage filters, 64..74 cover SiriUICore, and 74..80 cover VectorKit.', 'MPSImage filters, 64..74 cover SiriUICore, 74..80 cover VectorKit,\n    // and 80..94 handle backdrop resampling and separable blur passes.')
p.write_text(s)
for p in [Path('README.md'),Path('vgpu/performance.md')]:
    s=p.read_text().replace('commits ten command buffers','commits eleven command buffers').replace('The guest test covers the two single-view forms.', 'The guest test covers the two single-view forms.')
    s=s.replace('only the target changed.', '''only the target changed.
- The eleventh buffer runs the wake compositor’s `downsample_blur_vert_lph` and `downsample_8_frag_lph`. The guest submits a red and blue texture and reads the BGRA surface. The three observed pixels were `ffff0000`, `ff800080` and `ff0000ff`.''')
    s=s.replace('None of these tests establishes visual parity', '''All twelve tested downsample, narrow-blur and upsample programs also preserved a constant input with the supplied RGB scale of 0.5 and unchanged alpha. None of these tests establishes visual parity''')
    s=s.replace('The test verifies the exact specialization with controlled vertices and uniforms.', '''The next cold boot translated this specialization at wake. The display service then stopped at `downsample_8_frag_lph`. That pair now passes the separate guest test above.''')
    s=s.replace('node app/check-fixed.mjs /path/to/inputs/data.img','node app/check-fixed.mjs /path/to/inputs/data.img\nnode app/check-blur.mjs /path/to/inputs/data.img')
    p.write_text(s)
