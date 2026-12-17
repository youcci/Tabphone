from pathlib import Path
src=Path('drive/guard-check.mjs').read_text()
section=src[src.index('    const fp16='):src.index('    assert.ok(fp16')].replace('const fp16=', 'const arithmetic=')
section=section[:section.index('        0x52870000')]+'''        0x528000e3,0x52800064,0x52800045, // w3=7, w4=3, w5=2
        0x0e020ca2, // dup v2.4h,w5
        0x1ee20060, // scvtf h0,w3
        0x1ee30081, // ucvtf h1,w4
        0x5e79d846, // scvtf h6,h2
        0x1fc11807, // fmadd h7,h0,h1,h6
        0x1ee118e8, // fdiv h8,h7,h1
        0x4e083d09,0x4e083cea, // x9=quotient, x10=accumulation
        0xd53b442b, // mrs x11,fpsr
        0x17fffff8  // b .-32
'''+section[section.index('      ]);'):].replace('65536*6','65536*9')
a=src.index('    // Keep a short branch')
src=src[:a]+'''    // 7*3+2 is exact. Dividing by 3 rounds and sets FPSR.IXC.
'''+section+r'''    assert.ok(arithmetic.jitSteps>4_000_000);
    assert.match(arithmetic.regs,/x9\s+00000000000047ab/);
    assert.match(arithmetic.regs,/x10\s+0000000000004dc0/);
    assert.match(arithmetic.regs,/x11\s+0000000000000010/);
    console.log(name,'FP16 arithmetic loop passed. Median for 65,536 iterations',arithmetic.ms.toFixed(2),'ms');
'''+src[a:]
Path('app/check-arm64.mjs').write_text(src)
