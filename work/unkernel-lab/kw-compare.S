// SPDX-License-Identifier: AGPL-3.0-only
// AArch64 pair stress test. Take one side exit every other iteration.
// Both untaken comparisons must agree with the running sum. The loop
// backedge writes a real result, so it must not use the CMP fast path.
.text
.globl _start
_start:
    mov x0, #0
    mov x3, #0
    mov x4, #0x200000
    mov x5, #55
1:
    mov x1, #34
    add x1, x1, #21
    cmp x1, x5
    b.ne fail
    add x0, x0, x1
    add x3, x3, #55
    cmp x0, x3
    b.ne fail
    and w2, w4, #1
    cmp w2, #0
    b.eq 2f
    add x0, x0, #1
    add x3, x3, #1
2:
    subs x4, x4, #1
    b.ne 1b
    sub sp, sp, #32
    add x1, sp, #31
    mov w2, #10
    strb w2, [x1]
3:
    udiv x3, x0, x2
    msub x4, x3, x2, x0
    add w4, w4, #48
    strb w4, [x1, #-1]!
    mov x0, x3
    cbnz x0, 3b
    mov x0, #1
    add x2, sp, #32
    sub x2, x2, x1
    mov x8, #64
    svc #0
    mov x0, #0
    b done
fail:
    mov x0, #1
done:
    mov x8, #93
    svc #0
