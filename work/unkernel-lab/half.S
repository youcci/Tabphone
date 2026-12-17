// SPDX-License-Identifier: GPL-3.0-or-later
// Entered only in the AArch64 guest. Preserve the Darwin red zone and
// every vector, including the high halves of ABI-preserved lanes.
.text
.macro VECTORS op, base, off
    \op q0,q1,[\base,#(\off+0)]
    \op q2,q3,[\base,#(\off+32)]
    \op q4,q5,[\base,#(\off+64)]
    \op q6,q7,[\base,#(\off+96)]
    \op q8,q9,[\base,#(\off+128)]
    \op q10,q11,[\base,#(\off+160)]
    \op q12,q13,[\base,#(\off+192)]
    \op q14,q15,[\base,#(\off+224)]
    \op q16,q17,[\base,#(\off+256)]
    \op q18,q19,[\base,#(\off+288)]
    \op q20,q21,[\base,#(\off+320)]
    \op q22,q23,[\base,#(\off+352)]
    \op q24,q25,[\base,#(\off+384)]
    \op q26,q27,[\base,#(\off+416)]
    \op q28,q29,[\base,#(\off+448)]
    \op q30,q31,[\base,#(\off+480)]
.endm

// Each site is exactly 48 bytes. x16 and LR are restored on either exit.
// With an unsupported FP mode, execute the original instruction through
// the regular exception path. The next instruction in that case is B.
.p2align 3
.globl lab_half_site
.hidden lab_half_site
lab_half_site:
    stp x16,x30,[sp,#-144]!
    ldr w16, 2f
    ldr x30, 3f
    blr x30
    cbz w16, 1f
    ldp x16,x30,[sp],#144
    brk #0
1:  ldp x16,x30,[sp],#144
2:  brk #1
    brk #0
3:  .quad 0

.globl lab_half_gate
.hidden lab_half_gate
.type lab_half_gate,%function
lab_half_gate:
    sub sp,sp,#672
    stp x0,x1,[sp]
    stp x2,x3,[sp,#16]
    stp x4,x5,[sp,#32]
    stp x6,x7,[sp,#48]
    stp x8,x9,[sp,#64]
    stp x10,x11,[sp,#80]
    stp x12,x13,[sp,#96]
    stp x14,x15,[sp,#112]
    stp x17,x30,[sp,#128]
    VECTORS stp, sp, 160
    mov w0,w16
    add x1,sp,#160
    add x2,sp,#144
    mrs x3,fpcr
    add x4,sp,#156
    mrs x5,nzcv
    mrs x6,fpsr
    str x5,[x2]
    stp w3,w6,[sp,#152]
    bl tabphone_half
    and w16,w0,#1
    ldr x5,[sp,#144]
    ldp w3,w6,[sp,#152]
    msr fpcr,x3
    msr fpsr,x6
    msr nzcv,x5
    VECTORS ldp, sp, 160
    ldp x17,x30,[sp,#128]
    ldp x14,x15,[sp,#112]
    ldp x12,x13,[sp,#96]
    ldp x10,x11,[sp,#80]
    ldp x8,x9,[sp,#64]
    ldp x6,x7,[sp,#48]
    ldp x4,x5,[sp,#32]
    ldp x2,x3,[sp,#16]
    ldp x0,x1,[sp]
    add sp,sp,#672
    ret
.size lab_half_gate, .-lab_half_gate

// Check the assembly against the reference before installing any sites.
// x0 points at the 32 vectors followed by NZCV, FPCR, FPSR.
.globl lab_half_check
.hidden lab_half_check
.type lab_half_check,%function
lab_half_check:
    stp x19,x30,[sp,#-96]!
    stp d8,d9,[sp,#16]
    stp d10,d11,[sp,#32]
    stp d12,d13,[sp,#48]
    stp d14,d15,[sp,#64]
    mrs x2,fpcr
    mrs x3,fpsr
    stp x2,x3,[sp,#80]
    mov x19,x0
    VECTORS ldp, x19, 0
    ldr x2,[x19,#512]
    ldr w3,[x19,#520]
    ldr w4,[x19,#524]
    msr nzcv,x2
    msr fpcr,x3
    msr fpsr,x4
    mov w16,w1
    bl lab_half_gate
    mrs x2,nzcv
    mrs x3,fpcr
    mrs x4,fpsr
    str x2,[x19,#512]
    str w3,[x19,#520]
    str w4,[x19,#524]
    VECTORS stp, x19, 0
    cmp x0,x19
    csel w0,w16,wzr,eq
    ldp x2,x3,[sp,#80]
    msr fpcr,x2
    msr fpsr,x3
    ldp d14,d15,[sp,#64]
    ldp d12,d13,[sp,#48]
    ldp d10,d11,[sp,#32]
    ldp d8,d9,[sp,#16]
    ldp x19,x30,[sp],#96
    ret
.size lab_half_check, .-lab_half_check
.section .note.GNU-stack,"",%progbits
