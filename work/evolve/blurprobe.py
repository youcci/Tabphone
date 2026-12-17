from pathlib import Path
p=Path('virtual-metal/probe.m')
s=p.read_text().replace('    CFRelease(surface);\n    NSURL *mpsURL','    NSURL *mpsURL')
s=s.replace('    puts("Metal: shared event handle verified");','''    // The wake compositor downsamples a backdrop before drawing its
    // foreground. Check the original shader through a shared BGRA target.
    p.vertexFunction=[lib newFunctionWithName:@"downsample_blur_vert_lph"];
    p.fragmentFunction=[lib newFunctionWithName:@"downsample_8_frag_lph"];
    if(!p.vertexFunction||!p.fragmentFunction)return 46;
    pipe=[device newRenderPipelineStateWithDescriptor:p error:&err];
    MTLSamplerDescriptor *filter=[MTLSamplerDescriptor new];
    filter.minFilter=filter.magFilter=MTLSamplerMinMagFilterLinear;
    id<MTLSamplerState> linear=[device newSamplerStateWithDescriptor:filter];
    if(!pipe||!linear)return 47;
    memcpy(uniform.contents,vertices,sizeof(vertices));
    float *offsets=(float*)((char*)uniform.contents+2304);
    for(unsigned i=0;i<4;i++)offsets[i*2]=(float)(i+1)/W;
    *(__fp16*)((char*)uniform.contents+2560)=1;
    for(unsigned i=0;i<W*H;i++)((unsigned*)data.contents)[i]=i%W<W/2?0xff0000ff:0xffff0000;
    cb=[queue commandBuffer];
    blit=[cb blitCommandEncoder];
    [blit copyFromBuffer:data sourceOffset:0 sourceBytesPerRow:W*4 sourceBytesPerImage:bytes
        sourceSize:MTLSizeMake(W,H,1) toTexture:background destinationSlice:0 destinationLevel:0 destinationOrigin:MTLOriginMake(0,0,0)];
    [blit endEncoding];
    enc=[cb renderCommandEncoderWithDescriptor:luma];
    [enc setRenderPipelineState:pipe];
    [enc setVertexBuffer:uniform offset:0 atIndex:0];
    [enc setVertexBuffer:uniform offset:256 atIndex:2];
    [enc setVertexBuffer:uniform offset:512 atIndex:3];
    [enc setFragmentBuffer:uniform offset:2304 atIndex:1];
    [enc setFragmentBuffer:uniform offset:2560 atIndex:6];
    [enc setFragmentTexture:background atIndex:3];
    [enc setFragmentSamplerState:linear atIndex:0];
    [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
    [enc endEncoding];
    [cb commit];[cb waitUntilCompleted];
    if(cb.status!=MTLCommandBufferStatusCompleted)return 48;
    if(IOSurfaceLock(surface,kIOSurfaceLockReadOnly,NULL))return 49;
    unsigned *line=(unsigned*)IOSurfaceGetBaseAddress(surface)+16*W;
    unsigned left=line[12],mixed=line[32],right=line[52];
    IOSurfaceUnlock(surface,kIOSurfaceLockReadOnly,NULL);
    CFRelease(surface);
    printf("Metal: downsample %08x %08x %08x\\n",left,mixed,right);
    if(left!=0xffff0000||right!=0xff0000ff||(mixed&0xff00ff00)!=0xff000000||
       (mixed&255)<32||((mixed>>16)&255)<32)return 50;
    puts("Metal: wake blur verified");
    puts("Metal: shared event handle verified");''')
p.write_text(s)
p=Path('app/check-guest-metal.mjs')
s=p.read_text().replace("'Metal: blit verified',","'downsample_blur_vert_lph + downsample_8_frag_lph','Metal: wake blur verified','Metal: blit verified',").replace(".length,10);",".length,11);")
p.write_text(s)
