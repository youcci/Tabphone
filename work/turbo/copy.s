.text
  adr x9, data
  mov x10, #0x1000
  mov x11, #0
loop:
  eor x11,x11,x10
  msr TTBR0_EL1,x11
  mov x3, #16
copies:
  add x1,x1,#1
  sttr x1,[x9]
  ldtr x2,[x9]
  add x4,x4,x2
  sub x3,x3,#1
  cbnz x3, copies
  b loop
.p2align 12
data:
  .quad 0
