movz x0,#0x30,lsl #16
msr cpacr_el1,x0
isb
movz x9,#0x4010,lsl #16
movz x10,#0x4050,lsl #16
movz x10,#0x4051,lsl #16
mov x1,#5
mov x2,#9
stp x10,x1,[x9]
stp x9,x2,[x10]
mov x3,x9
mov x4,#0
mov x5,#0
mov x6,#0
mov x7,#0
mov x8,#0
ldr x3,[x3]
ldp x3,x4,[x3]
add x5,x5,x4
ldr q0,[x3]
fmov x3,d0
umov x4,v0.d[1]
str x4,[x3,#16]
ldr x6,[x3,#16]
str q0,[x3,#16]
ldp x7,x8,[x3,#16]
stp x3,x4,[x3,#16]
