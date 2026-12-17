from pathlib import Path
p=Path('app/metal-worker.mjs')
s=p.read_text().replace('''    const n=api.compile();
    if(n<=0||n>262144)throw Error();
    const source=new TextDecoder().decode(new Uint8Array(api.memory.buffer,api.result(),n));
    self.postMessage({source});''','''    const source=[];
    for(let i=0;i<4;i++){
      const n=api.compile(i);
      if(n>0&&n<=262144){
        source[i]=new TextDecoder().decode(new Uint8Array(api.memory.buffer,api.result(),n));
      }
    }
    if(!source.length)throw Error();
    self.postMessage({source});''')
p.write_text(s)
p=Path('app/metal.mjs')
s=p.read_text().replace("  const code='diagnostic(off, derivative_uniformity);\\n'+shader.replace('// AIR background',translated)+bindings+source;","""  const code='diagnostic(off, derivative_uniformity);\\n'+shader.replace('// AIR background',translated)+bindings+source;""")
p.write_text(s)
p=Path('metal/colors.mjs')
s=p.read_text().replace('    await display.glass.installMetal(source);','''    const results=[];
    for(let i=0;i<4;i++){
    try{
    await display.glass.installMetal(source[i]);''').replace('    return {gamut};','''    results.push({i,gamut});
    }catch(error){results.push({i,error:error.message.slice(0,200)});}
    }
    return JSON.stringify(results);''')
p.write_text(s)
