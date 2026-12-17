from pathlib import Path
p=Path('virtual-metal/probe.m')
s=p.read_text()
a=s.index('    id<MTLFunction> filter=')
b=s.index('    puts("Metal: compute verified");',a)
part=s[a:b].replace('@"D8F18H"', '(phase?@"U16P3F3H":@"D8F18H")').replace('@"D8F18V"', '(phase?@"U16P3F3V":@"D8F18V")')
part=part.replace('desc.pixelFormat=MTLPixelFormatRGBA8Unorm;', 'desc.pixelFormat=phase?MTLPixelFormatR8Unorm:MTLPixelFormatRGBA8Unorm;').replace('    id<MTLTexture> dest=', '    if(phase)desc.pixelFormat=MTLPixelFormatBGRA8Unorm;\n    id<MTLTexture> dest=')
part=part.replace('1.f/18.f;', 'phase?1.f/3.f:1.f/18.f;').replace('=i%W<W/2?', '=phase||i%W<W/2?')
part=part.replace('    if(filtered[16*W+2]', '''    if(phase){
      for(int y=0;y<H-1;y++)for(int x=0;x<W-1;x++)
        if(filtered[y*W+x]!=0xffdf0000)return 41;
      puts("Metal: R8 and BGRA filters verified");
    }else if(filtered[16*W+2]''')
s=s[:a]+'''    // Exercise both ordinary storage textures and MPS single-channel masks.
    for(int phase=0;phase<2;phase++){
'''+''.join('  '+line+'\n' for line in part.splitlines())+'    }\n'+s[b:]
p.write_text(s)
for file in ['app/check-guest-metal.mjs','evolve/observe.mjs']:
 p=Path(file)
 p.write_text(p.read_text().replace('length,9);','length,10);').replace("'Metal: compute verified',","'Translated guest compute kernel U16P3F3H','Translated guest compute kernel U16P3F3V',\n      'Metal: R8 and BGRA filters verified','Metal: compute verified',"))
