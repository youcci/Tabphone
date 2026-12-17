from pathlib import Path
p=Path("metal-bridge/src/lib.rs")
s=p.read_text().replace('[&str; 10]','[&str; 11]').replace('    "D8F18H",','    "D8F18H",\n    "D8F18V",')
s=s.replace('let kernel = profile == 13;', 'let kernel = matches!(profile,13|14);').replace('13 => 9,','13 | 14 => profile - 4,').replace('and 13 handles MPSImage.', 'and 13–14 handle MPSImage.')
p.write_text(s)
p=Path("app/metal-compute.mjs")
s=p.read_text().replace("check(name==='D8F18H','unsupported kernel')","check(name==='D8F18H'||name==='D8F18V','unsupported kernel')").replace('u64(v,24)),13,bytes','u64(v,24)),name.endsWith(\'H\')?13:14,bytes').replace('D8F18H uses only','Both image kernels use only')
p.write_text(s)
p=Path("virtual-metal/probe.m")
s=p.read_text().replace('    MTLSamplerDescriptor *sd=', '''    id<MTLFunction> vertical=[mps newFunctionWithName:@"D8F18V" constantValues:[MTLFunctionConstantValues new] error:&err];
    id<MTLComputePipelineState> second=vertical?[device newComputePipelineStateWithFunction:vertical error:&err]:nil;
    if(!second)return 35;
    MTLSamplerDescriptor *sd=''').replace('    desc.usage=MTLTextureUsageShaderWrite;', '''    desc.usage=MTLTextureUsageShaderRead|MTLTextureUsageShaderWrite;
    id<MTLTexture> temp=[device newTextureWithDescriptor:desc];''').replace('if(!sampler||!dest)', 'if(!sampler||!dest||!temp)')
s=s.replace('    [compute setTexture:dest atIndex:0];','    [compute setTexture:temp atIndex:0];')
s=s.replace('    [compute dispatchThreads:MTLSizeMake(W,H,1) threadsPerThreadgroup:MTLSizeMake(8,8,1)];','''    [compute dispatchThreadgroups:MTLSizeMake(W/8,H/8,1) threadsPerThreadgroup:MTLSizeMake(8,8,1)];
    [compute setComputePipelineState:second];
    [compute setTexture:dest atIndex:0];
    [compute setTexture:temp atIndex:1];
    // Leave the last row and column of the prefilled output untouched.
    [compute dispatchThreads:MTLSizeMake(W-1,H-1,1) threadsPerThreadgroup:MTLSizeMake(8,8,1)];''')
s=s.replace('    id<MTLComputeCommandEncoder> compute=[cb computeCommandEncoder];','''    memset((char*)data.contents+bytes,0x55,bytes);
    blit=[cb blitCommandEncoder];
    [blit copyFromBuffer:data sourceOffset:bytes sourceBytesPerRow:W*4 sourceBytesPerImage:bytes
      sourceSize:MTLSizeMake(W,H,1) toTexture:dest destinationSlice:0 destinationLevel:0 destinationOrigin:MTLOriginMake(0,0,0)];
    [blit endEncoding];
    id<MTLComputeCommandEncoder> compute=[cb computeCommandEncoder];''')
s=s.replace('    puts("Metal: compute verified");','''    for(int y=0;y<H;y++)if(filtered[y*W+W-1]!=0x55555555)return 36;
    for(int x=0;x<W;x++)if(filtered[(H-1)*W+x]!=0x55555555)return 37;
    puts("Metal: compute verified");''')
p.write_text(s)
p=Path("app/check-guest-metal.mjs")
p.write_text(p.read_text().replace("'Translated guest compute kernel D8F18H','Metal: compute verified'", "'Translated guest compute kernel D8F18H','Translated guest compute kernel D8F18V','Metal: compute verified'"))
for p in [Path('README.md'),Path('vgpu/performance.md')]:
 s=p.read_text().replace('dispatches the MPSImage compute function `D8F18H` over 64 × 32 pixels and copies the result to a shared buffer.', 'dispatches the MPSImage kernels `D8F18H` and `D8F18V` in sequence and copies the result to a shared buffer. The first dispatch covers 64 × 32 pixels. The second covers 63 × 31 and leaves sentinel values in the last row and column unchanged.').replace('Compute support covers one image kernel.', 'Compute support covers two image kernels.')
 p.write_text(s)
