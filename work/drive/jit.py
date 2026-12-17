from pathlib import Path
p=Path('Vetro/docs/specs/jit.md')
s=p.read_text()
a=s.index('### The dispatcher (system mode)')
if 'instruction words in a per-thread' not in s:
 p.write_text(s[:a]+'''The SIMD helper keeps decoded instruction words in a per-thread table of
256 entries. A hit requires equality of all 32 instruction bits. The table
contains the decoded operation and register usage. Every execution reads
the current operands, FPCR, FPSR and condition flags as applicable.

In the default FP mode the helper can evaluate finite scalar half-precision
multiply-add, division and integer conversions using binary64 intermediates.
Products of two halves are exact. A fused sum must pass the exact-sum check.
For division the normalized ratio has a denominator below 4096, so an
inexact binary64 rounding cannot turn a non-tie into a binary16 tie.
Zero divisors, special operands and uncertain sums go to the interpreter.
The helper stages the result before updating the vector and cumulative FPSR.

'''+s[a:])
