// Exercise actual Metal in an iOS process under Carryseed.
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#import <IOSurface/IOSurfaceRef.h>
#include <stdio.h>
#include <string.h>
int main(void) {
  @autoreleasepool {
    setbuf(stdout, NULL);
    id<MTLDevice> device = MTLCreateSystemDefaultDevice();
    if (!device) { puts("Metal: device unavailable"); return 1; }
    printf("Metal: %s (%s)\n", device.name.UTF8String, NSStringFromClass(device.class).UTF8String);
    id<MTLCommandQueue> queue = [device newCommandQueue];
    if (!queue) { puts("Metal: queue unavailable"); return 2; }
    id<MTLBuffer> src = [device newBufferWithLength:4096 options:MTLResourceStorageModeShared];
    id<MTLBuffer> dst = [device newBufferWithLength:4096 options:MTLResourceStorageModeShared];
    if (!src || !dst) { puts("Metal: buffers unavailable"); return 3; }
    for (unsigned i=0;i<4096;i++) ((unsigned char*)src.contents)[i]=(i*37+53)&255;
    memset(dst.contents, 0, 4096);
    MTLTextureDescriptor *packed=[MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGR5A1Unorm width:128 height:4 mipmapped:NO];
    packed.storageMode=MTLStorageModePrivate;
    id<MTLTexture> tex=[device newTextureWithDescriptor:packed];
    if(!tex)return 28;
    id<MTLCommandBuffer> cb = [queue commandBuffer];
    id<MTLBlitCommandEncoder> blit = [cb blitCommandEncoder];
    [blit copyFromBuffer:src sourceOffset:128 toBuffer:dst destinationOffset:256 size:1024];
    [blit fillBuffer:dst range:NSMakeRange(512,512) value:0x5a];
    [blit copyFromBuffer:src sourceOffset:0 sourceBytesPerRow:256 sourceBytesPerImage:1024
      sourceSize:MTLSizeMake(128,4,1) toTexture:tex destinationSlice:0 destinationLevel:0 destinationOrigin:MTLOriginMake(0,0,0)];
    [blit copyFromTexture:tex sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0,0,0)
      sourceSize:MTLSizeMake(128,4,1) toBuffer:dst destinationOffset:2048 destinationBytesPerRow:256 destinationBytesPerImage:1024];
    [blit endEncoding];
    puts("Metal: submitting blit");
    [cb commit]; [cb waitUntilCompleted];
    if (cb.status != MTLCommandBufferStatusCompleted) return 4;
    for (unsigned i=0;i<4096;i++) {
      unsigned value=i>=512&&i<1024?90:i>=256&&i<1280?((i-128)*37+53)&255:0;
      if(i>=2048&&i<3072)value=((i-2048)*37+53)&255;
      if (((unsigned char*)dst.contents)[i]!=value) { printf("Metal: mismatch at %u\n",i);return 5; }
    }
    puts("Metal: blit verified");
    id<MTLDepthStencilState> state=[device newDepthStencilStateWithDescriptor:[MTLDepthStencilDescriptor new]];
    if(!state)return 29;
    NSError *err=nil;
    puts("Metal: loading QuartzCore");
    NSURL *url=[NSURL fileURLWithPath:@"/System/Library/Frameworks/QuartzCore.framework/default.metallib"];
    id<MTLLibrary> lib=[device newLibraryWithURL:url error:&err];
    if(!lib){puts("Metal: library unavailable");return 6;}
    MTLRenderPipelineDescriptor *p=[MTLRenderPipelineDescriptor new];
    p.vertexFunction=[lib newFunctionWithName:@"variable_blur_vert_lpf"];
    p.fragmentFunction=[lib newFunctionWithName:@"glass_background_r_lpf"];
    if(!p.vertexFunction||!p.fragmentFunction){puts("Metal: missing functions");return 7;}
    MTLVertexDescriptor *vd=[MTLVertexDescriptor vertexDescriptor];
    vd.layouts[0].stride=32;
    for(int k=0;k<3;k++){
      vd.attributes[k].format=k?MTLVertexFormatFloat2:MTLVertexFormatFloat4;
      vd.attributes[k].offset=k?8+8*k:0;
      vd.attributes[k].bufferIndex=0;
    }
    p.vertexDescriptor=vd;
    p.colorAttachments[0].pixelFormat=MTLPixelFormatRGBA8Unorm;
    p.rasterSampleCount=4;
    p.depthAttachmentPixelFormat=MTLPixelFormatDepth32Float;
    id<MTLRenderPipelineState> pipe=[device newRenderPipelineStateWithDescriptor:p error:&err];
    if(!pipe){puts("Metal: pipeline unavailable");return 8;}
    enum { W=64,H=32, bytes=W*H*4 };
    MTLTextureDescriptor *desc=[MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm width:W height:H mipmapped:NO];
    desc.storageMode=MTLStorageModePrivate;
    desc.usage=MTLTextureUsageRenderTarget;
    id<MTLTexture> output=[device newTextureWithDescriptor:desc];
    id<MTLTexture> staging=[device newTextureWithDescriptor:desc];
    MTLTextureDescriptor *ms=[desc copy];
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
    if(!staging||!less||!depth||!multisample)return 21;
    desc.usage=MTLTextureUsageShaderRead;
    id<MTLTexture> background=[device newTextureWithDescriptor:desc];
    desc.pixelFormat=MTLPixelFormatRGBA16Float;
    id<MTLTexture> distance=[device newTextureWithDescriptor:desc];
    if (!background||!output||!distance){puts("Metal: texture unavailable");return 9;}
    id<MTLBuffer> data=[device newBufferWithLength:bytes*4 options:MTLResourceStorageModeShared];
    id<MTLBuffer> uniform=[device newBufferWithLength:4096 options:MTLResourceStorageModeShared];
    if(!data||!uniform)return 10;
    memset(data.contents,0,bytes*4);
    memset(uniform.contents,0,4096);
    // Split red and blue input, with a circular signed-distance mask.
    for(int y=0;y<H;y++)for(int x=0;x<W;x++){
      int i=y*W+x;
      ((unsigned*)data.contents)[i]=x<W/2?0xff1622df:0xffe67216;
      __fp16 *s=(__fp16*)((char*)data.contents+bytes)+i*4;
      float dx=x-31.5f,dy=y-15.5f,len=__builtin_sqrtf(dx*dx+dy*dy);
      s[0]=len-14; s[1]=dx/len; s[2]=dy/len; s[3]=1;
    }
    float vertices[24]={-1,1,0,1,0,0,0,0, 3,1,0,1,2,0,2,0, -1,-3,0,1,0,2,0,2};
    memcpy(uniform.contents,vertices,sizeof(vertices));
    unsigned indices[3]={0,1,2};
    memcpy((char*)uniform.contents+2048,indices,sizeof(indices));
    float *matrix=(float*)((char*)uniform.contents+256);
    for(int i=0;i<4;i++)matrix[i*5]=1;
    float *maps=(float*)((char*)uniform.contents+512);
    maps[0]=maps[1]=maps[4]=maps[5]=1;
    float *g=(float*)((char*)uniform.contents+768);
    g[0]=1.f/W;g[3]=1.f/H;g[4]=6;g[5]=1.f/6;g[6]=2;g[7]=.2;g[8]=-1;g[9]=1;g[10]=3;
    g[11]=5;g[13]=.2;g[15]=.125;g[18]=4;g[19]=.25;
    for(int j=0;j<3;j++)for(int k=0;k<3;k++)((__fp16*)g)[40+12*j+k*5]=1;
    g[40]=g[41]=g[42]=g[43]=1;g[45]=2;g[46]=5;g[47]=10;g[49]=6;g[51]=1;
    g[56]=g[59]=1;g[62]=1;g[63]=2;g[65]=1;g[68]=4;g[69]=.5;g[73]=6;g[76]=g[78]=1;
    float *ext=(float*)((char*)uniform.contents+1280);
    ext[0]=.2;ext[2]=ext[3]=1;
    ((float*)((char*)uniform.contents+1536))[0]=1;
    id<MTLSharedEvent> event=[device newSharedEvent];
    if(!event)return 13;
    event.signaledValue=1;
    MTLSharedEventHandle *token=[event newSharedEventHandle];
    id<MTLSharedEvent> peer=token?[device newSharedEventWithHandle:token]:nil;
    if(!peer||peer.signaledValue!=1){puts("Metal: event import failed");return 26;}
    IOSurfaceRef surface=IOSurfaceCreate((__bridge CFDictionaryRef)@{
      (id)kIOSurfaceWidth:@(W),(id)kIOSurfaceHeight:@(H),
      (id)kIOSurfaceBytesPerElement:@4,(id)kIOSurfaceBytesPerRow:@(W*4),
      (id)kIOSurfacePixelFormat:@(0x42475241)
    });
    if(!surface){puts("Metal: IOSurface unavailable");return 14;}
    NSString *variants[]={
      @"glass_background_r_lpf",@"glass_background_minimal_lpf",
      @"glass_background_cr_lpf",@"glass_background_c_lpf",
      @"glass_background_e_lpf",@"glass_background_re_lpf",
      @"glass_background_ce_lpf",@"glass_background_all_lpf",
      @"glass_background_r_lph",@"glass_background_minimal_lph",
      @"glass_background_cr_lph",@"glass_background_c_lph",
      @"glass_background_e_lph",@"glass_background_re_lph",
      @"glass_background_ce_lph",@"glass_background_all_lph",
      @"glass_foreground_lph",@"glass_foreground_lpf"};
    for(int trial=0;trial<=18;trial++){
      if(trial==17){
        memset(g,0,80);
        g[0]=1.f/W;g[3]=1.f/H;g[4]=2;g[5]=.5;g[8]=1;g[12]=-1;g[13]=1;
      }
      if(trial==18){
        p.vertexFunction=[lib newFunctionWithName:@"variable_blur_vert_lpf"];
        *(float*)((char*)uniform.contents+1536)=1;
      }
      if(trial==9){
        // The last 40 floating-point fields of this ABI are half-width.
        // Pack separately before replacing the original fields.
        __fp16 tail[40];
        for(int i=0;i<40;i++)tail[i]=g[40+i];
        memcpy(g+40,tail,sizeof(tail));
        *(__fp16*)((char*)uniform.contents+1536)=1;
        p.vertexFunction=[lib newFunctionWithName:@"variable_blur_vert_lph"];
        if(!p.vertexFunction)return 19;
      }
      if(trial==1){
        p.rasterSampleCount=1;
        p.depthAttachmentPixelFormat=MTLPixelFormatInvalid;
        desc.usage=MTLTextureUsageRenderTarget;
        desc.storageMode=MTLStorageModeShared;
        desc.pixelFormat=MTLPixelFormatBGRA8Unorm;
        output=[device newTextureWithDescriptor:desc iosurface:surface plane:0];
        p.colorAttachments[0].pixelFormat=desc.pixelFormat;
        if(!output){puts("Metal: surface unavailable");return 15;}
      }
      if(trial){
        p.fragmentFunction=[lib newFunctionWithName:variants[trial-1]];
        if(trial==4){
          p.colorAttachments[0].blendingEnabled=YES;
          p.colorAttachments[0].sourceRGBBlendFactor=MTLBlendFactorOne;
          p.colorAttachments[0].sourceAlphaBlendFactor=MTLBlendFactorOne;
          p.colorAttachments[0].destinationRGBBlendFactor=MTLBlendFactorOneMinusSourceAlpha;
          p.colorAttachments[0].destinationAlphaBlendFactor=MTLBlendFactorOneMinusSourceAlpha;
        }
        if(!p.fragmentFunction)return 19;
        pipe=[device newRenderPipelineStateWithDescriptor:p error:&err];
        if(!pipe){puts("Metal: surface pipeline unavailable");return 20;}
        // Mutate the guest-owned background before the next submission.
        for(int i=0;i<W*H;i++)((unsigned*)data.contents)[i]=0xff14ae27+trial*0x400;
      }
      cb=[queue commandBuffer];
      if(!trial)[cb encodeSignalEvent:event value:2];
      [cb encodeWaitForEvent:peer value:trial+3];
      blit=[cb blitCommandEncoder];
      for(int i=0;i<2;i++){
        [blit copyFromBuffer:data sourceOffset:i*bytes sourceBytesPerRow:W*(i?8:4)
         sourceBytesPerImage:bytes*(i?2:1) sourceSize:MTLSizeMake(W,H,1) toTexture:i?distance:background
         destinationSlice:0 destinationLevel:0 destinationOrigin:MTLOriginMake(0,0,0)];
      }
      [blit endEncoding];
      MTLRenderPassDescriptor *pass=[MTLRenderPassDescriptor renderPassDescriptor];
      pass.colorAttachments[0].texture=trial?output:multisample;
      if(!trial){
        *(uint64_t*)dst.contents=0;
        pass.visibilityResultBuffer=dst;
        pass.colorAttachments[0].resolveTexture=output;
        pass.depthAttachment.texture=depth;
        pass.depthAttachment.loadAction=MTLLoadActionClear;
        pass.depthAttachment.clearDepth=1;
        pass.depthAttachment.storeAction=MTLStoreActionDontCare;
      }
      pass.colorAttachments[0].loadAction=MTLLoadActionClear;
      // Discard must preserve the attachment clear including alpha.
      pass.colorAttachments[0].clearColor=MTLClearColorMake(0,0,0,trial?0:1);
      pass.colorAttachments[0].storeAction=trial?MTLStoreActionStore:MTLStoreActionMultisampleResolve;
      id<MTLRenderCommandEncoder> draw=[cb renderCommandEncoderWithDescriptor:pass];
      [draw setRenderPipelineState:pipe];
      MTLVertexAmplificationViewMapping identity={0,0};
      [draw setVertexAmplificationCount:1 viewMappings:trial?&identity:NULL];
      [draw setDepthClipMode:MTLDepthClipModeClip];
      [draw setDepthStencilState:trial?state:less];
      if(!trial)[draw useResource:background usage:MTLResourceUsageRead stages:MTLRenderStageFragment];
      if(!trial)[draw setVisibilityResultMode:MTLVisibilityResultModeBoolean offset:0];
      [draw setVertexBuffer:uniform offset:0 atIndex:0];
      [draw setVertexBuffer:uniform offset:256 atIndex:2];
      [draw setVertexBuffer:uniform offset:512 atIndex:3];
      [draw setFragmentBuffer:uniform offset:768 atIndex:1];
      if(trial<=16)[draw setFragmentBuffer:uniform offset:1280 atIndex:9];
      [draw setFragmentBuffer:uniform offset:1536 atIndex:6];
      [draw setFragmentTexture:background atIndex:3];
      [draw setFragmentTexture:distance atIndex:4];
      if(trial==4){
        [draw drawIndexedPrimitives:MTLPrimitiveTypeTriangle indexCount:3 indexType:MTLIndexTypeUInt32
          indexBuffer:uniform indexBufferOffset:2048];
      }else{
        [draw drawPrimitives:(trial==3?MTLPrimitiveTypeTriangleStrip:MTLPrimitiveTypeTriangle) vertexStart:0 vertexCount:3];
      }
      [draw endEncoding];
      blit=[cb blitCommandEncoder];
      if(!trial){
        [blit copyFromTexture:output sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0,0,0)
          sourceSize:MTLSizeMake(W,H,1) toTexture:staging destinationSlice:0 destinationLevel:0
          destinationOrigin:MTLOriginMake(0,0,0)];
      }
      [blit copyFromTexture:trial?output:staging sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0,0,0)
        sourceSize:MTLSizeMake(W,H,1) toBuffer:data destinationOffset:bytes*3 destinationBytesPerRow:W*4 destinationBytesPerImage:bytes];
      [blit endEncoding];
      [cb encodeSignalEvent:event value:trial+4];
      puts("Metal: submitting glass");
      [cb commit];
      if(!trial){
        if(![peer waitUntilSignaledValue:2 timeoutMS:5000])return 45;
        event.signaledValue=3;
        puts("Metal: signal before wait verified");
      }
      [cb waitUntilCompleted];
      if(cb.status!=MTLCommandBufferStatusCompleted)return 11;
      if(!trial && *(uint64_t*)dst.contents!=1){puts("Metal: visibility mismatch");return 33;}
      if(![peer waitUntilSignaledValue:trial+4 timeoutMS:2000])return 27;
      unsigned *pixels=(unsigned*)((char*)data.contents+bytes*3);
      unsigned left=pixels[16*W+26],right=pixels[16*W+38];
      printf("Metal: output %08x %08x %08x\n",pixels[0],left,right);
      if(event.signaledValue!=(uint64_t)trial+4){puts("Metal: missing event");return 16;}
      if(trial){
        if(IOSurfaceLock(surface,kIOSurfaceLockReadOnly,NULL))return 17;
        unsigned center=((unsigned*)IOSurfaceGetBaseAddress(surface))[16*W+26];
        IOSurfaceUnlock(surface,kIOSurfaceLockReadOnly,NULL);
        printf("Metal: IOSurface %08x\n",center);
        int green=(center>>8)&255;
        if(pixels[0]||center!=left||green<173+4*trial||green>175+4*trial||!(center>>24))return 18;
      }else if(pixels[0]!=0xff000000||!(left>>24)||!(right>>24)||(left&255)<150||((right>>16)&255)<150||
         (left&255)<=((left>>16)&255)||(right&255)>=((right>>16)&255))return 12;
    }
    // Overlapping triangles use [[color(0)]]. Both sample the last
    // uniform texture, so the second must observe the first increment.
    p.vertexFunction=[lib newFunctionWithName:@"std_vert1_lph"];
    p.fragmentFunction=[lib newFunctionWithName:@"luma_boost_lph"];
    if(!p.vertexFunction||!p.fragmentFunction)return 22;
    p.colorAttachments[0].blendingEnabled=NO;
    vd.attributes[3].format=MTLVertexFormatHalf4;
    vd.attributes[3].offset=24;
    vd.attributes[3].bufferIndex=0;
    p.vertexDescriptor=vd;
    pipe=[device newRenderPipelineStateWithDescriptor:p error:&err];
    if(!pipe){puts("Metal: luma pipeline unavailable");return 23;}
    __fp16 *boost=(__fp16*)((char*)uniform.contents+1792);
    boost[0]=boost[1]=boost[2]=1;
    memcpy((char*)uniform.contents+2048+sizeof(indices),indices,sizeof(indices));
    MTLRenderPassDescriptor *luma=[MTLRenderPassDescriptor renderPassDescriptor];
    luma.colorAttachments[0].texture=output;
    luma.colorAttachments[0].loadAction=MTLLoadActionClear;
    luma.colorAttachments[0].clearColor=MTLClearColorMake(0,0,.25,1);
    luma.colorAttachments[0].storeAction=MTLStoreActionStore;
    cb=[queue commandBuffer];
    id<MTLRenderCommandEncoder> enc=[cb renderCommandEncoderWithDescriptor:luma];
    [enc setRenderPipelineState:pipe];
    [enc setVertexBuffer:uniform offset:0 atIndex:0];
    [enc setVertexBuffer:uniform offset:0 atIndex:2];
    [enc setVertexBufferOffset:256 atIndex:2];
    [enc setVertexBuffer:uniform offset:512 atIndex:3];
    [enc setFragmentBuffer:uniform offset:0 atIndex:1];
    [enc setFragmentBufferOffset:1792 atIndex:1];
    [enc setFragmentTexture:background atIndex:3];
    [enc drawIndexedPrimitives:MTLPrimitiveTypeTriangle indexCount:6 indexType:MTLIndexTypeUInt32
      indexBuffer:uniform indexBufferOffset:2048];
    [enc endEncoding];
    [cb commit];[cb waitUntilCompleted];
    if(cb.status!=MTLCommandBufferStatusCompleted)return 24;
    if(IOSurfaceLock(surface,kIOSurfaceLockReadOnly,NULL))return 25;
    unsigned boosted=((unsigned*)IOSurfaceGetBaseAddress(surface))[16*W+26];
    IOSurfaceUnlock(surface,kIOSurfaceLockReadOnly,NULL);
    printf("Metal: repeated framebuffer fetch %08x\n",boosted);
    int red=(boosted>>16)&255,green=(boosted>>8)&255,blue=boosted&255;
    if(red<76||red>80||green!=red||blue<140||blue>144||(boosted>>24)!=255)return 26;
    puts("Metal: framebuffer fetch verified");
    NSURL *mpsURL=[NSURL fileURLWithPath:@"/System/Library/Frameworks/MetalPerformanceShaders.framework/Frameworks/MPSImage.framework/default.metallib"];
    id<MTLLibrary> mps=[device newLibraryWithURL:mpsURL error:&err];
    // Exercise both ordinary storage textures and MPS single-channel masks.
    for(int phase=0;phase<2;phase++){
      id<MTLFunction> filter=[mps newFunctionWithName:(phase?@"U16P3F3H":@"D8F18H") constantValues:[MTLFunctionConstantValues new] error:&err];
      if(!filter){puts("Metal: image kernel unavailable");return 30;}
      id<MTLComputePipelineState> image=[device newComputePipelineStateWithFunction:filter error:&err];
      if(!image){puts("Metal: image pipeline unavailable");return 31;}
      id<MTLFunction> vertical=[mps newFunctionWithName:(phase?@"U16P3F3V":@"D8F18V") constantValues:[MTLFunctionConstantValues new] error:&err];
      id<MTLComputePipelineState> second=vertical?[device newComputePipelineStateWithFunction:vertical error:&err]:nil;
      if(!second)return 35;
      MTLSamplerDescriptor *sd=[MTLSamplerDescriptor new];
      sd.normalizedCoordinates=NO;
      sd.minFilter=sd.magFilter=MTLSamplerMinMagFilterLinear;
      id<MTLSamplerState> sampler=[device newSamplerStateWithDescriptor:sd];
      desc.pixelFormat=phase?MTLPixelFormatR8Unorm:MTLPixelFormatRGBA8Unorm;
      desc.storageMode=MTLStorageModePrivate;
      desc.usage=MTLTextureUsageShaderRead|MTLTextureUsageShaderWrite;
      id<MTLTexture> temp=[device newTextureWithDescriptor:desc];
      if(phase)desc.pixelFormat=MTLPixelFormatBGRA8Unorm;
      id<MTLTexture> dest=[device newTextureWithDescriptor:desc];
      if(!sampler||!dest||!temp)return 32;
      memset(uniform.contents,0,128);
      unsigned short *dim=uniform.contents;
      dim[0]=W;dim[1]=H;
      float *params=uniform.contents;
      params[4]=params[9]=1;
      for(int k=12;k<28;k++)params[k]=phase?1.f/3.f:1.f/18.f;
      params[28]=1;
      cb=[queue commandBuffer];
      for(int i=0;i<W*H;i++)((unsigned*)data.contents)[i]=phase||i%W<W/2?0xff1622df:0xffe67216;
      blit=[cb blitCommandEncoder];
      [blit copyFromBuffer:data sourceOffset:0 sourceBytesPerRow:W*4 sourceBytesPerImage:bytes
        sourceSize:MTLSizeMake(W,H,1) toTexture:background destinationSlice:0 destinationLevel:0 destinationOrigin:MTLOriginMake(0,0,0)];
      [blit endEncoding];
      memset((char*)data.contents+bytes,0x55,bytes);
      blit=[cb blitCommandEncoder];
      [blit copyFromBuffer:data sourceOffset:bytes sourceBytesPerRow:W*4 sourceBytesPerImage:bytes
        sourceSize:MTLSizeMake(W,H,1) toTexture:dest destinationSlice:0 destinationLevel:0 destinationOrigin:MTLOriginMake(0,0,0)];
      [blit endEncoding];
      id<MTLComputeCommandEncoder> compute=[cb computeCommandEncoder];
      [compute setComputePipelineState:image];
      [compute useResource:background usage:MTLResourceUsageRead];
      [compute setBuffer:uniform offset:0 atIndex:0];
      [compute setTexture:temp atIndex:0];
      [compute setTexture:background atIndex:1];
      if(phase)[compute setSamplerState:sampler lodMinClamp:0 lodMaxClamp:0 atIndex:0];
      else [compute setSamplerState:sampler atIndex:0];
      [compute dispatchThreadgroups:MTLSizeMake(W/8,H/8,1) threadsPerThreadgroup:MTLSizeMake(8,8,1)];
      [compute memoryBarrierWithScope:MTLBarrierScopeTextures];
      [compute setComputePipelineState:second];
      [compute setTexture:dest atIndex:0];
      [compute setTexture:temp atIndex:1];
      // Leave the last row and column of the prefilled output untouched.
      [compute dispatchThreads:MTLSizeMake(W-1,H-1,1) threadsPerThreadgroup:MTLSizeMake(8,8,1)];
      [compute endEncoding];
      blit=[cb blitCommandEncoder];
      [blit copyFromTexture:dest sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0,0,0)
        sourceSize:MTLSizeMake(W,H,1) toBuffer:data destinationOffset:bytes*3 destinationBytesPerRow:W*4 destinationBytesPerImage:bytes];
      [blit endEncoding];
      [cb commit];[cb waitUntilCompleted];
      if(cb.status!=MTLCommandBufferStatusCompleted)return 33;
      unsigned *filtered=(unsigned*)((char*)data.contents+bytes*3);
      printf("Metal: filtered %08x %08x %08x\n",filtered[16*W+2],filtered[16*W+32],filtered[16*W+61]);
      if(phase){
        for(int y=0;y<H-1;y++)for(int x=0;x<W-1;x++)
          if(filtered[y*W+x]!=0xffdf0000)return 41;
        puts("Metal: R8 and BGRA filters verified");
      }else if(filtered[16*W+2]!=0xff1622df||filtered[16*W+61]!=0xffe67216)return 34;
      for(int y=0;y<H;y++)if(filtered[y*W+W-1]!=0x55555555)return 36;
      for(int x=0;x<W;x++)if(filtered[(H-1)*W+x]!=0x55555555)return 37;
    }
    puts("Metal: compute verified");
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
    MTLTextureDescriptor *levels=[MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatR8Unorm
      width:128 height:128 mipmapped:YES];
    levels.storageMode=MTLStorageModePrivate;
    levels.usage=MTLTextureUsageShaderRead|MTLTextureUsagePixelFormatView|MTLTextureUsageRenderTarget;
    id<MTLTexture> mipmap=[heap newTextureWithDescriptor:levels];
    id<MTLTexture> last=[mipmap newTextureViewWithPixelFormat:MTLPixelFormatR8Unorm textureType:MTLTextureType2D
      levels:NSMakeRange(7,1) slices:NSMakeRange(0,1)];
    MTLTextureDescriptor *faces=[MTLTextureDescriptor textureCubeDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
      size:8 mipmapped:NO];
    faces.storageMode=MTLStorageModePrivate;
    id<MTLTexture> environment=[device newTextureWithDescriptor:faces];
    MTLTextureDescriptor *array=[faces copy];
    array.textureType=MTLTextureType2DArray;
    array.arrayLength=6;
    id<MTLTexture> layers=[device newTextureWithDescriptor:array];
    id<MTLBuffer> one=[device newBufferWithLength:1 options:MTLResourceStorageModeShared];
    id<MTLBuffer> small=[device newBufferWithLength:1 options:MTLResourceStorageModeShared];
    if(!one||!small)return 43;
    *(unsigned char*)one.contents=0xab;
    *(unsigned char*)small.contents=0;
    if(!scratch||!cube||!mipmap||!last||!environment||!layers){puts("Metal: heap unavailable");return 38;}
    for(unsigned i=0;i<4096;i++)((unsigned char*)src.contents)[i]=(i*37+i/256+53)&255;
    memset(dst.contents,0x52,4096);
    cb=[queue commandBuffer];
    blit=[cb blitCommandEncoder];
    [blit copyFromBuffer:src sourceOffset:0 toBuffer:scratch destinationOffset:0 size:4096];
    [blit copyFromBuffer:scratch sourceOffset:0 sourceBytesPerRow:256 sourceBytesPerImage:1024
      sourceSize:MTLSizeMake(64,4,3) toTexture:cube destinationSlice:0 destinationLevel:0 destinationOrigin:MTLOriginMake(0,0,1)];
    [blit copyFromTexture:cube sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0,0,2)
      sourceSize:MTLSizeMake(32,4,2) toBuffer:dst destinationOffset:0 destinationBytesPerRow:256 destinationBytesPerImage:1024];
    memset(data.contents,0x37,128*128);
    [blit copyFromBuffer:data sourceOffset:0 sourceBytesPerRow:128 sourceBytesPerImage:16384
      sourceSize:MTLSizeMake(128,128,1) toTexture:mipmap destinationSlice:0 destinationLevel:0 destinationOrigin:MTLOriginMake(0,0,0)];
    [blit generateMipmapsForTexture:mipmap];
    [blit copyFromTexture:last sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0,0,0)
      sourceSize:MTLSizeMake(1,1,1) toBuffer:dst destinationOffset:3072 destinationBytesPerRow:1 destinationBytesPerImage:1];
    // A one-byte write must leave the three adjacent bytes in the
    // shared destination unchanged even on a word-aligned GPU queue.
    for(unsigned level=6;level<=7;level++){
      unsigned w=128>>level,at=2560+(level-6)*256;
      [blit copyFromBuffer:src sourceOffset:at sourceBytesPerRow:w sourceBytesPerImage:w*w
        sourceSize:MTLSizeMake(w,w,1) toTexture:mipmap destinationSlice:0 destinationLevel:level destinationOrigin:MTLOriginMake(0,0,0)];
      [blit copyFromTexture:mipmap sourceSlice:0 sourceLevel:level sourceOrigin:MTLOriginMake(0,0,0)
        sourceSize:MTLSizeMake(w,w,1) toBuffer:dst destinationOffset:at destinationBytesPerRow:w destinationBytesPerImage:w*w];
    }
    [blit copyFromBuffer:one sourceOffset:0 sourceBytesPerRow:1 sourceBytesPerImage:1
      sourceSize:MTLSizeMake(1,1,1) toTexture:last destinationSlice:0 destinationLevel:0 destinationOrigin:MTLOriginMake(0,0,0)];
    [blit copyFromTexture:last sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0,0,0)
      sourceSize:MTLSizeMake(1,1,1) toBuffer:small destinationOffset:0 destinationBytesPerRow:1 destinationBytesPerImage:1];
    for(unsigned face=0;face<6;face++)
      [blit copyFromBuffer:src sourceOffset:face*256 sourceBytesPerRow:32 sourceBytesPerImage:256
        sourceSize:MTLSizeMake(8,8,1) toTexture:environment destinationSlice:face destinationLevel:0 destinationOrigin:MTLOriginMake(0,0,0)];
    [blit copyFromTexture:environment sourceSlice:0 sourceLevel:0 toTexture:layers
      destinationSlice:0 destinationLevel:0 sliceCount:6 levelCount:1];
    for(unsigned face=0;face<6;face++)
      [blit copyFromTexture:layers sourceSlice:face sourceLevel:0 sourceOrigin:MTLOriginMake(0,0,0)
        sourceSize:MTLSizeMake(8,8,1) toBuffer:data destinationOffset:bytes*2+face*256
        destinationBytesPerRow:32 destinationBytesPerImage:256];
    [blit endEncoding];
    MTLRenderPassDescriptor *mipPass=[MTLRenderPassDescriptor renderPassDescriptor];
    mipPass.colorAttachments[0].texture=mipmap;
    mipPass.colorAttachments[0].level=5;
    mipPass.colorAttachments[0].clearColor=MTLClearColorMake(1,0,0,1);
    mipPass.colorAttachments[0].loadAction=MTLLoadActionClear;
    mipPass.colorAttachments[0].storeAction=MTLStoreActionStore;
    id<MTLRenderCommandEncoder> mipDraw=[cb renderCommandEncoderWithDescriptor:mipPass];
    [mipDraw useHeap:heap stages:MTLRenderStageFragment];
    [mipDraw endEncoding];
    blit=[cb blitCommandEncoder];
    for(unsigned level=4;level<=5;level++){
      [blit copyFromTexture:mipmap sourceSlice:0 sourceLevel:level sourceOrigin:MTLOriginMake(0,0,0)
        sourceSize:MTLSizeMake(4,4,1) toBuffer:dst destinationOffset:level==4?3328:3584
        destinationBytesPerRow:4 destinationBytesPerImage:16];
    }
    [blit endEncoding];
    [cb commit];[cb waitUntilCompleted];
    if(cb.status!=MTLCommandBufferStatusCompleted)return 39;
    if(*(unsigned char*)small.contents!=0xab)return 44;
    puts("Metal: one-byte buffers verified");
    if(memcmp(src.contents,(char*)data.contents+bytes*2,6*256)!=0)return 42;
    puts("Metal: cube and array slices verified");
    for(unsigned i=0;i<4096;i++){
      unsigned expected=i<2048&&i%256<128?((unsigned char*)src.contents)[1024+i]:0x52;
      if((i>=2560&&i<2564)||i==2816)expected=((unsigned char*)src.contents)[i];
      if(i==3072||(i>=3328&&i<3344))expected=0x37;
      if(i>=3584&&i<3600)expected=0xff;
      if(((unsigned char*)dst.contents)[i]!=expected)return 40;
    }
    puts("Metal: mip render target and residency verified");
    puts("Metal: R8 mip tails verified");
    puts("Metal: private heap and 3D blit verified");
    // The wake compositor downsamples a backdrop before drawing its
    // foreground. Check the original shader through a shared BGRA target.
    p.vertexFunction=[lib newFunctionWithName:@"downsample_blur_vert_lph"];
    MTLSamplerDescriptor *filter=[MTLSamplerDescriptor new];
    filter.minFilter=filter.magFilter=MTLSamplerMinMagFilterLinear;
    filter.mipFilter=MTLSamplerMipFilterNearest;
    id<MTLSamplerState> linear=[device newSamplerStateWithDescriptor:filter];
    if(!linear)return 47;
    memcpy(uniform.contents,vertices,sizeof(vertices));
    float *offsets=(float*)((char*)uniform.contents+2304);
    *(__fp16*)((char*)uniform.contents+2560)=1;
    NSString *passes[]={@"downsample_8_frag_lph",@"alpha_threshold_lph",@"alpha_smooth_threshold_lph"};
    for(unsigned trial=0;trial<3;trial++){
      p.fragmentFunction=[lib newFunctionWithName:passes[trial]];
      if(!p.vertexFunction||!p.fragmentFunction)return 46;
      pipe=[device newRenderPipelineStateWithDescriptor:p error:&err];
      if(!pipe)return 47;
      memset(offsets,0,80);
      if(!trial){
        for(unsigned i=0;i<4;i++)offsets[i*2]=(float)(i+1)/W;
        for(unsigned i=0;i<W*H;i++)((unsigned*)data.contents)[i]=i%W<W/2?0xff0000ff:0xffff0000;
      }else{
        // The two threshold shaders embed a sampler. Draw transparent and
        // opaque regions without binding a sampler in the command stream.
        __fp16 *mask=(__fp16*)offsets;
        mask[4]=mask[7]=1;
        if(trial==1)mask[8]=.5;
        else mask[0]=1;
        for(unsigned i=0;i<W*H;i++)((unsigned*)data.contents)[i]=i%W<W/2?0:0xffffffff;
      }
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
      if(!trial){
        [enc setVertexSamplerState:linear atIndex:0];
        [enc setFragmentSamplerState:linear atIndex:0];
        [enc setScissorRect:(MTLScissorRect){0,0,W/2,H}];
        [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
        [enc memoryBarrierWithScope:MTLBarrierScopeTextures afterStages:MTLRenderStageFragment
              beforeStages:MTLRenderStageFragment];
        [enc setVertexSamplerState:linear lodMinClamp:0 lodMaxClamp:0 atIndex:0];
        [enc setFragmentSamplerState:linear lodMinClamp:0 lodMaxClamp:0 atIndex:0];
        [enc setScissorRect:(MTLScissorRect){W/2,0,W/2,H}];
      }
      [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
      [enc endEncoding];
      [cb commit];[cb waitUntilCompleted];
      if(cb.status!=MTLCommandBufferStatusCompleted)return 48;
      if(IOSurfaceLock(surface,kIOSurfaceLockReadOnly,NULL))return 49;
      unsigned *line=(unsigned*)IOSurfaceGetBaseAddress(surface)+16*W;
      unsigned left=line[12],mixed=line[32],right=line[52];
      IOSurfaceUnlock(surface,kIOSurfaceLockReadOnly,NULL);
      if(!trial){
        printf("Metal: downsample %08x %08x %08x\n",left,mixed,right);
        if(left!=0xffff0000||right!=0xff0000ff||(mixed&0xff00ff00)!=0xff000000||
           (mixed&255)<32||((mixed>>16)&255)<32)return 50;
        puts("Metal: wake blur verified");
      }else{
        printf("Metal: mask %u %08x %08x\n",trial,left,right);
        if(left||right!=0xffff0000)return 51;
      }
    }
    // Build an integer distance map from the alpha discontinuity just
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
    printf("Metal: outline samples %08x %08x %08x %08x\n",
       seed[16*W+32],spread[16*W+31],rim[16*W+31],rim[16*W+32]);
    for(unsigned y=0;y<H;y++)for(unsigned x=0;x<W;x++){
      unsigned edge=x>=W/2&&(x==W/2||x==W-1||y==0||y==H-1);
      if(seed[y*W+x]!=(edge?x+(y<<16):0))return 56;
    }
    if(spread[16*W+31]!=0x00100020||spread[16*W+30]||spread[16*W+33]!=0x00100020)return 57;
    if(rim[16*W+31]!=0xffff0000||rim[16*W+32]!=0xff00ff00)return 58;
    puts("Metal: outline coordinates verified");
    CFRelease(surface);
    puts("Metal: alpha thresholds verified");
    puts("Metal: shared event handle verified");
    puts("Metal: IOSurface and shared events verified");
    puts("Metal: QuartzCore glass verified");
    return 0;
  }
}
