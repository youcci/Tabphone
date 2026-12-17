from pathlib import Path
p=Path("virtual-metal/probe.m")
s=p.read_text().replace("    id<MTLRenderPipelineState> pipe=", """    p.rasterSampleCount=4;
    p.depthAttachmentPixelFormat=MTLPixelFormatDepth32Float;
    id<MTLRenderPipelineState> pipe=""").replace("    if(!staging)return 21;", """    MTLTextureDescriptor *ms=[desc copy];
    ms.textureType=MTLTextureType2DMultisample;
    ms.sampleCount=4;
    ms.storageMode=MTLStorageModeMemoryless;
    id<MTLTexture> multisample=[device newTextureWithDescriptor:ms];
    ms.pixelFormat=MTLPixelFormatDepth32Float;
    ms.storageMode=MTLStorageModePrivate;
    id<MTLTexture> depth=[device newTextureWithDescriptor:ms];
    MTLDepthStencilDescriptor *test=[MTLDepthStencilDescriptor new];
    test.depthCompareFunction=MTLCompareFunctionLess;
    test.depthWriteEnabled=YES;
    id<MTLDepthStencilState> less=[device newDepthStencilStateWithDescriptor:test];
    if(!staging||!less||!depth||!multisample)return 21;""").replace("        desc.usage=MTLTextureUsageRenderTarget;", """        p.rasterSampleCount=1;
        p.depthAttachmentPixelFormat=MTLPixelFormatInvalid;
        desc.usage=MTLTextureUsageRenderTarget;""").replace("      pass.colorAttachments[0].texture=output;", """      pass.colorAttachments[0].texture=trial?output:multisample;
      if(!trial){
        pass.colorAttachments[0].resolveTexture=output;
        pass.depthAttachment.texture=depth;
        pass.depthAttachment.loadAction=MTLLoadActionClear;
        pass.depthAttachment.clearDepth=1;
        pass.depthAttachment.storeAction=MTLStoreActionDontCare;
      }""").replace("      pass.colorAttachments[0].storeAction=MTLStoreActionStore;", "      pass.colorAttachments[0].storeAction=trial?MTLStoreActionStore:MTLStoreActionMultisampleResolve;").replace("      [draw setDepthStencilState:state];","      [draw setDepthStencilState:trial?state:less];").replace('    puts("Metal: compute verified");','''    puts("Metal: compute verified");
    MTLHeapDescriptor *hd=[MTLHeapDescriptor new];
    hd.size=4<<20;
    hd.storageMode=MTLStorageModePrivate;
    id<MTLHeap> heap=[device newHeapWithDescriptor:hd];
    id<MTLBuffer> scratch=[heap newBufferWithLength:4096 options:MTLResourceStorageModePrivate];
    MTLTextureDescriptor *volume=[MTLTextureDescriptor new];
    volume.textureType=MTLTextureType3D;
    volume.width=64;volume.height=4;volume.depth=4;
    volume.pixelFormat=MTLPixelFormatRGBA8Unorm;
    volume.storageMode=MTLStorageModePrivate;
    id<MTLTexture> cube=[heap newTextureWithDescriptor:volume];
    if(!scratch||!cube){puts("Metal: heap unavailable");return 38;}
    for(unsigned i=0;i<4096;i++)((unsigned char*)src.contents)[i]=(i*37+i/256+53)&255;
    memset(dst.contents,0x52,4096);
    cb=[queue commandBuffer];
    blit=[cb blitCommandEncoder];
    [blit copyFromBuffer:src sourceOffset:0 toBuffer:scratch destinationOffset:0 size:4096];
    [blit copyFromBuffer:scratch sourceOffset:0 sourceBytesPerRow:256 sourceBytesPerImage:1024
      sourceSize:MTLSizeMake(64,4,3) toTexture:cube destinationSlice:0 destinationLevel:0 destinationOrigin:MTLOriginMake(0,0,1)];
    [blit copyFromTexture:cube sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0,0,2)
      sourceSize:MTLSizeMake(32,4,2) toBuffer:dst destinationOffset:0 destinationBytesPerRow:256 destinationBytesPerImage:1024];
    [blit endEncoding];
    [cb commit];[cb waitUntilCompleted];
    if(cb.status!=MTLCommandBufferStatusCompleted)return 39;
    for(unsigned i=0;i<4096;i++){
      unsigned expected=i<2048&&i%256<128?((unsigned char*)src.contents)[1024+i]:0x52;
      if(((unsigned char*)dst.contents)[i]!=expected)return 40;
    }
    puts("Metal: private heap and 3D blit verified");''')
p.write_text(s)
for file in ['app/check-guest-metal.mjs','evolve/observe.mjs']:
 p=Path(file)
 p.write_text(p.read_text().replace('length,8);','length,9);').replace("'Metal: compute verified',","'Metal: compute verified','Metal: private heap and 3D blit verified',"))
