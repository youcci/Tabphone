from pathlib import Path
p=Path('virtual-metal/probe.m')
s=p.read_text()
a=s.index('    CFRelease(surface);\n    puts("Metal: alpha thresholds verified");')
s=s[:a]+'''    // Build an integer distance map from the alpha discontinuity just
    // drawn. A jump propagates the edge to its immediate neighbors.
    desc.pixelFormat=MTLPixelFormatRG16Uint;
    desc.storageMode=MTLStorageModePrivate;
    desc.usage=MTLTextureUsageRenderTarget|MTLTextureUsageShaderRead;
    id<MTLTexture> edges=[device newTextureWithDescriptor:desc];
    id<MTLTexture> jump=[device newTextureWithDescriptor:desc];
    if(!edges||!jump)return 52;
    __fp16 *init=(__fp16*)((char*)uniform.contents+2816);
    __fp16 *step=(__fp16*)((char*)uniform.contents+3072);
    __fp16 *outline=(__fp16*)((char*)uniform.contents+3328);
    init[0]=.5;step[0]=1;step[1]=0;step[2]=.5;
    outline[0]=outline[3]=outline[5]=outline[7]=1;
    outline[8]=outline[9]=2;outline[10]=outline[11]=outline[12]=.5;
    NSString *brim[]={@"brim_init_lph",@"brim_jump_lph",@"brim_outline_lph"};
    cb=[queue commandBuffer];
    for(int i=0;i<3;i++){
      p.vertexFunction=[lib newFunctionWithName:i?@"variable_blur_vert_lph":@"std_vert1_lph"];
      p.fragmentFunction=[lib newFunctionWithName:brim[i]];
      if(i)vd.attributes[3].format=MTLVertexFormatInvalid;
      p.vertexDescriptor=vd;
      id<MTLTexture> target=i==0?edges:i==1?jump:output;
      p.colorAttachments[0].pixelFormat=target.pixelFormat;
      if(!p.vertexFunction||!p.fragmentFunction)return 53;
      pipe=[device newRenderPipelineStateWithDescriptor:p error:&err];
      if(!pipe)return 54;
      luma.colorAttachments[0].texture=target;
      luma.colorAttachments[0].clearColor=MTLClearColorMake(0,0,0,0);
      enc=[cb renderCommandEncoderWithDescriptor:luma];
      [enc setRenderPipelineState:pipe];
      [enc setVertexBuffer:uniform offset:0 atIndex:0];
      [enc setVertexBuffer:uniform offset:256 atIndex:2];
      [enc setVertexBuffer:uniform offset:512 atIndex:3];
      [enc setFragmentBuffer:uniform offset:2816+i*256 atIndex:1];
      if(i==2)[enc setFragmentBuffer:uniform offset:2560 atIndex:6];
      [enc setFragmentTexture:i==0?background:i==1?edges:jump atIndex:3];
      if(i)[enc setFragmentTexture:background atIndex:4];
      [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
      [enc endEncoding];
      blit=[cb blitCommandEncoder];
      [blit copyFromTexture:target sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0,0,0)
        sourceSize:MTLSizeMake(W,H,1) toBuffer:data destinationOffset:(i+1)*bytes
        destinationBytesPerRow:W*4 destinationBytesPerImage:bytes];
      [blit endEncoding];
    }
    [cb commit];[cb waitUntilCompleted];
    if(cb.status!=MTLCommandBufferStatusCompleted)return 55;
    unsigned *seed=(unsigned*)((char*)data.contents+bytes);
    unsigned *spread=seed+W*H,*rim=spread+W*H;
    printf("Metal: outline samples %08x %08x %08x %08x\\n",
       seed[16*W+32],spread[16*W+31],rim[16*W+31],rim[16*W+32]);
    for(unsigned y=0;y<H;y++)for(unsigned x=0;x<W;x++){
      unsigned edge=x>=W/2&&(x==W/2||x==W-1||y==0||y==H-1);
      if(seed[y*W+x]!=(edge?x+(y<<16):0))return 56;
    }
    if(spread[16*W+31]!=0x00100020||spread[16*W+30]||spread[16*W+33]!=0x00100020)return 57;
    puts("Metal: outline coordinates verified");
'''+s[a:]
p.write_text(s)
p=Path('app/check-guest-metal.mjs')
s=p.read_text().replace("      'Metal: alpha thresholds verified',","""      'std_vert1_lph + brim_init_lph','variable_blur_vert_lph + brim_jump_lph',
      'variable_blur_vert_lph + brim_outline_lph','Metal: outline coordinates verified',
      'Metal: alpha thresholds verified',""").replace('.length,27);','.length,28);')
p.write_text(s)
