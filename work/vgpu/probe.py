from pathlib import Path
p=Path('virtual-metal/probe.m')
s=p.read_text().replace('#include <stdio.h>', '#import <IOSurface/IOSurface.h>\n#include <stdio.h>')
s=s.replace('    cb=[queue commandBuffer];','''    id<MTLSharedEvent> event=[device newSharedEvent];
    if(!event)return 13;
    event.signaledValue=2;
    IOSurfaceRef surface=IOSurfaceCreate((__bridge CFDictionaryRef)@{
      (id)kIOSurfaceWidth:@(W),(id)kIOSurfaceHeight:@(H),
      (id)kIOSurfaceBytesPerElement:@4,(id)kIOSurfaceBytesPerRow:@(W*4),
      (id)kIOSurfacePixelFormat:@(0x42475241)
    });
    if(!surface){puts("Metal: IOSurface unavailable");return 14;}
    for(int trial=0;trial<2;trial++){
    if(trial){
      desc.usage=MTLTextureUsageRenderTarget;
      desc.storageMode=MTLStorageModeShared;
      desc.pixelFormat=MTLPixelFormatBGRA8Unorm;
      output=[device newTextureWithDescriptor:desc iosurface:surface plane:0];
      p.colorAttachments[0].pixelFormat=desc.pixelFormat;
      pipe=[device newRenderPipelineStateWithDescriptor:p error:&err];
      if(!output||!pipe){puts("Metal: surface pipeline unavailable");return 15;}
      // Mutate the guest-owned background before the next submission.
      for(int i=0;i<W*H;i++)((unsigned*)data.contents)[i]=0xff14d627;
    }
    cb=[queue commandBuffer];
    [cb encodeWaitForEvent:event value:trial+2];''')
s=s.replace('    pass.colorAttachments[0].storeAction','''    // Discard must preserve the attachment clear including alpha.
    pass.colorAttachments[0].clearColor=MTLClearColorMake(0,0,0,trial?0:1);
    pass.colorAttachments[0].storeAction''')
s=s.replace('    puts("Metal: submitting glass");','''    [cb encodeSignalEvent:event value:trial+3];
    puts("Metal: submitting glass");''')
s=s.replace('    if(pixels[0]||','''    if(event.signaledValue!=(uint64_t)trial+3){puts("Metal: missing event");return 16;}
    if(trial){
      if(IOSurfaceLock(surface,kIOSurfaceLockReadOnly,NULL))return 17;
      unsigned center=((unsigned*)IOSurfaceGetBaseAddress(surface))[16*W+26];
      IOSurfaceUnlock(surface,kIOSurfaceLockReadOnly,NULL);
      printf("Metal: IOSurface %08x\\n",center);
      if(pixels[0]||center!=left||((center>>8)&255)<160||!(center>>24))return 18;
    }else if(pixels[0]!=0xff000000||''')
s=s.replace('    puts("Metal: QuartzCore glass verified");','''    }
    CFRelease(surface);
    puts("Metal: IOSurface and shared events verified");
    puts("Metal: QuartzCore glass verified");''')
start=s.index('    if(trial){')
end=s.index('    }\n    CFRelease')
s=s[:start]+''.join('  '+l for l in s[start:end].splitlines(True))+s[end:]
p.write_text(s)
p=Path('virtual-metal/build-guest.sh')
p.write_text(p.read_text().replace('-framework Metal -Wl,-objc_stubs_small','-framework Metal -framework IOSurface -Wl,-objc_stubs_small'))
