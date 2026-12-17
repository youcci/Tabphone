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
    id<MTLCommandBuffer> cb = [queue commandBuffer];
    id<MTLBlitCommandEncoder> blit = [cb blitCommandEncoder];
    [blit copyFromBuffer:src sourceOffset:128 toBuffer:dst destinationOffset:256 size:1024];
    [blit fillBuffer:dst range:NSMakeRange(512,512) value:0x5a];
    [blit endEncoding];
    puts("Metal: submitting blit");
    [cb commit]; [cb waitUntilCompleted];
    if (cb.status != MTLCommandBufferStatusCompleted) return 4;
    for (unsigned i=0;i<4096;i++) {
      unsigned value=i>=512&&i<1024?90:i>=256&&i<1280?((i-128)*37+53)&255:0;
      if (((unsigned char*)dst.contents)[i]!=value) { printf("Metal: mismatch at %u\n",i);return 5; }
    }
    puts("Metal: blit verified");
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
    id<MTLRenderPipelineState> pipe=[device newRenderPipelineStateWithDescriptor:p error:&err];
    if(!pipe){puts("Metal: pipeline unavailable");return 8;}
    enum { W=64,H=32, bytes=W*H*4 };
    MTLTextureDescriptor *desc=[MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm width:W height:H mipmapped:NO];
    desc.storageMode=MTLStorageModePrivate;
    desc.usage=MTLTextureUsageRenderTarget;
    id<MTLTexture> output=[device newTextureWithDescriptor:desc];
    id<MTLTexture> staging=[device newTextureWithDescriptor:desc];
    if(!staging)return 21;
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
    event.signaledValue=2;
    IOSurfaceRef surface=IOSurfaceCreate((__bridge CFDictionaryRef)@{
      (id)kIOSurfaceWidth:@(W),(id)kIOSurfaceHeight:@(H),
      (id)kIOSurfaceBytesPerElement:@4,(id)kIOSurfaceBytesPerRow:@(W*4),
      (id)kIOSurfacePixelFormat:@(0x42475241)
    });
    if(!surface){puts("Metal: IOSurface unavailable");return 14;}
    NSString *variants[]={@"glass_background_r_lpf",@"glass_background_minimal_lpf",
                          @"glass_background_cr_lpf",@"glass_background_c_lpf"};
    for(int trial=0;trial<5;trial++){
      if(trial==1){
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
        for(int i=0;i<W*H;i++)((unsigned*)data.contents)[i]=0xff14d627+trial*0x300;
      }
      cb=[queue commandBuffer];
      [cb encodeWaitForEvent:event value:trial+2];
      blit=[cb blitCommandEncoder];
      for(int i=0;i<2;i++){
        [blit copyFromBuffer:data sourceOffset:i*bytes sourceBytesPerRow:W*(i?8:4)
         sourceBytesPerImage:bytes*(i?2:1) sourceSize:MTLSizeMake(W,H,1) toTexture:i?distance:background
         destinationSlice:0 destinationLevel:0 destinationOrigin:MTLOriginMake(0,0,0)];
      }
      [blit endEncoding];
      MTLRenderPassDescriptor *pass=[MTLRenderPassDescriptor renderPassDescriptor];
      pass.colorAttachments[0].texture=output;
      pass.colorAttachments[0].loadAction=MTLLoadActionClear;
      // Discard must preserve the attachment clear including alpha.
      pass.colorAttachments[0].clearColor=MTLClearColorMake(0,0,0,trial?0:1);
      pass.colorAttachments[0].storeAction=MTLStoreActionStore;
      id<MTLRenderCommandEncoder> draw=[cb renderCommandEncoderWithDescriptor:pass];
      [draw setRenderPipelineState:pipe];
      [draw setVertexBuffer:uniform offset:0 atIndex:0];
      [draw setVertexBuffer:uniform offset:256 atIndex:2];
      [draw setVertexBuffer:uniform offset:512 atIndex:3];
      [draw setFragmentBuffer:uniform offset:768 atIndex:1];
      [draw setFragmentBuffer:uniform offset:1280 atIndex:9];
      [draw setFragmentBuffer:uniform offset:1536 atIndex:6];
      [draw setFragmentTexture:background atIndex:3];
      [draw setFragmentTexture:distance atIndex:4];
      if(trial==4){
        [draw drawIndexedPrimitives:MTLPrimitiveTypeTriangle indexCount:3 indexType:MTLIndexTypeUInt32
          indexBuffer:uniform indexBufferOffset:2048];
      }else{
        [draw drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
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
      [cb encodeSignalEvent:event value:trial+3];
      puts("Metal: submitting glass");
      [cb commit];[cb waitUntilCompleted];
      if(cb.status!=MTLCommandBufferStatusCompleted)return 11;
      unsigned *pixels=(unsigned*)((char*)data.contents+bytes*3);
      unsigned left=pixels[16*W+26],right=pixels[16*W+38];
      printf("Metal: output %08x %08x %08x\n",pixels[0],left,right);
      if(event.signaledValue!=(uint64_t)trial+3){puts("Metal: missing event");return 16;}
      if(trial){
        if(IOSurfaceLock(surface,kIOSurfaceLockReadOnly,NULL))return 17;
        unsigned center=((unsigned*)IOSurfaceGetBaseAddress(surface))[16*W+26];
        IOSurfaceUnlock(surface,kIOSurfaceLockReadOnly,NULL);
        printf("Metal: IOSurface %08x\n",center);
        int green=(center>>8)&255;
        if(pixels[0]||center!=left||green<213+3*trial||green>215+3*trial||!(center>>24))return 18;
      }else if(pixels[0]!=0xff000000||!(left>>24)||!(right>>24)||(left&255)<150||((right>>16)&255)<150||
         (left&255)<=((left>>16)&255)||(right&255)>=((right>>16)&255))return 12;
    }
    CFRelease(surface);
    puts("Metal: IOSurface and shared events verified");
    puts("Metal: QuartzCore glass verified");
    return 0;
  }
}
