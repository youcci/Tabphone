from pathlib import Path
p=Path('virtual-metal/probe.m')
s=p.read_text().replace('    if(!scratch||!cube||!mipmap||!last)', '''    MTLTextureDescriptor *faces=[MTLTextureDescriptor textureCubeDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
      size:8 mipmapped:NO];
    faces.storageMode=MTLStorageModePrivate;
    id<MTLTexture> environment=[device newTextureWithDescriptor:faces];
    MTLTextureDescriptor *array=[faces copy];
    array.textureType=MTLTextureType2DArray;
    array.arrayLength=6;
    id<MTLTexture> layers=[device newTextureWithDescriptor:array];
    if(!scratch||!cube||!mipmap||!last||!environment||!layers)''').replace('    [blit endEncoding];\n    [cb commit];[cb waitUntilCompleted];\n    if(cb.status!=MTLCommandBufferStatusCompleted)return 39;', '''    for(unsigned face=0;face<6;face++)
      [blit copyFromBuffer:src sourceOffset:face*256 sourceBytesPerRow:32 sourceBytesPerImage:256
        sourceSize:MTLSizeMake(8,8,1) toTexture:environment destinationSlice:face destinationLevel:0 destinationOrigin:MTLOriginMake(0,0,0)];
    [blit copyFromTexture:environment sourceSlice:0 sourceLevel:0 toTexture:layers
      destinationSlice:0 destinationLevel:0 sliceCount:6 levelCount:1];
    for(unsigned face=0;face<6;face++)
      [blit copyFromTexture:layers sourceSlice:face sourceLevel:0 sourceOrigin:MTLOriginMake(0,0,0)
        sourceSize:MTLSizeMake(8,8,1) toBuffer:data destinationOffset:bytes*2+face*256
        destinationBytesPerRow:32 destinationBytesPerImage:256];
    [blit endEncoding];
    [cb commit];[cb waitUntilCompleted];
    if(cb.status!=MTLCommandBufferStatusCompleted)return 39;
    if(memcmp(src.contents,(char*)data.contents+bytes*2,6*256)!=0)return 42;
    puts("Metal: cube and array slices verified");''')
p.write_text(s)
for file in ['app/check-guest-metal.mjs','evolve/observe.mjs']:
 p=Path(file)
 p.write_text(p.read_text().replace("'Metal: R8 mip tails verified',","'Metal: cube and array slices verified',\n      'Metal: R8 mip tails verified',"))
