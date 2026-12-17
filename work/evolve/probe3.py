from pathlib import Path
p=Path('app/metal-pipeline.mjs');p.write_text(p.read_text().replace('separate blend alpha factor','unsupported blend factors for RGB'))
p=Path('virtual-metal/probe.m')
s=p.read_text().replace('[draw drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];', '[draw drawPrimitives:(trial==3?MTLPrimitiveTypeTriangleStrip:MTLPrimitiveTypeTriangle) vertexStart:0 vertexCount:3];').replace('      [compute setComputePipelineState:second];', '      [compute memoryBarrierWithScope:MTLBarrierScopeTextures];\n      [compute setComputePipelineState:second];').replace('    // A one-byte write', '''    memset(data.contents,0x37,128*128);
    [blit copyFromBuffer:data sourceOffset:0 sourceBytesPerRow:128 sourceBytesPerImage:16384
      sourceSize:MTLSizeMake(128,128,1) toTexture:mipmap destinationSlice:0 destinationLevel:0 destinationOrigin:MTLOriginMake(0,0,0)];
    [blit generateMipmapsForTexture:mipmap];
    [blit copyFromTexture:mipmap sourceSlice:0 sourceLevel:7 sourceOrigin:MTLOriginMake(0,0,0)
      sourceSize:MTLSizeMake(1,1,1) toBuffer:dst destinationOffset:3072 destinationBytesPerRow:1 destinationBytesPerImage:1];
    // A one-byte write''').replace('      if(((unsigned char*)dst.contents)[i]!=expected)return 40;', '''      if(i==3072)expected=0x37;
      if(((unsigned char*)dst.contents)[i]!=expected)return 40;''')
p.write_text(s)
