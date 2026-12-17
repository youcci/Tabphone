from pathlib import Path
p=Path("virtual-metal/probe.m")
s=p.read_text().replace('    if(!scratch||!cube)', '''    MTLTextureDescriptor *levels=[MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatR8Unorm
      width:128 height:128 mipmapped:YES];
    levels.storageMode=MTLStorageModePrivate;
    id<MTLTexture> mipmap=[heap newTextureWithDescriptor:levels];
    if(!scratch||!cube||!mipmap)''').replace('    [blit endEncoding];\n    [cb commit];[cb waitUntilCompleted];\n    if(cb.status!=MTLCommandBufferStatusCompleted)return 39;', '''    // A one-byte write must leave the three adjacent bytes in the
    // shared destination unchanged even on a word-aligned GPU queue.
    for(unsigned level=6;level<=7;level++){
      unsigned w=128>>level,at=2560+(level-6)*256;
      [blit copyFromBuffer:src sourceOffset:at sourceBytesPerRow:w sourceBytesPerImage:w*w
        sourceSize:MTLSizeMake(w,w,1) toTexture:mipmap destinationSlice:0 destinationLevel:level destinationOrigin:MTLOriginMake(0,0,0)];
      [blit copyFromTexture:mipmap sourceSlice:0 sourceLevel:level sourceOrigin:MTLOriginMake(0,0,0)
        sourceSize:MTLSizeMake(w,w,1) toBuffer:dst destinationOffset:at destinationBytesPerRow:w destinationBytesPerImage:w*w];
    }
    [blit endEncoding];
    [cb commit];[cb waitUntilCompleted];
    if(cb.status!=MTLCommandBufferStatusCompleted)return 39;''').replace('      if(((unsigned char*)dst.contents)[i]!=expected)return 40;', '''      if((i>=2560&&i<2564)||i==2816)expected=((unsigned char*)src.contents)[i];
      if(((unsigned char*)dst.contents)[i]!=expected)return 40;''').replace('    puts("Metal: private heap and 3D blit verified");','    puts("Metal: R8 mip tails verified");\n    puts("Metal: private heap and 3D blit verified");')
p.write_text(s)
for file in ['app/check-guest-metal.mjs','evolve/observe.mjs']:
 p=Path(file)
 p.write_text(p.read_text().replace("'Metal: private heap and 3D blit verified',","'Metal: R8 mip tails verified','Metal: private heap and 3D blit verified',"))
