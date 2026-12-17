from pathlib import Path
src=Path('app/check-arm64.mjs')
s=src.read_text()
a=s.index('    // The three constants sit')
z=s[s.index('    const fp16='):a]
b=z.index('        0x52870000')
c=z.index('      ]);',b)
z=z[:b]+'''        0x52888001,0x0e020c30, // v16.4h = four 4s
        0x2ef9da05, // frsqrte v5.4h,v16.4h
        0x2e451ca7,0x0ec73e07,0x2e451ce5, // Newton refinement
        0x2e451ca7,0x0ec73e07,0x2e471ca5, // repeat with reversed final multiply
        0x4e083ca2,0x4e083ce3, // move both results to X registers
        0x17fffff7 // b .-36
'''+z[c:]
z=z.replace('65536*6+(i?0:7)','65536*10+(i?0:5)').replace('fp16','refined').replace('3_000_000','5_000_000').replace('FP16 reciprocal square root loop','FP16 estimate and two refinements')
src.write_text(s[:a]+'''    // Two refinements of the estimate must preserve the temporary,
    // the final vector and the instruction count through the JIT.
'''+z+s[a:])
