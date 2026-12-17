mov x2,x1
movk x2,#0xb400,lsl #48
ldp x4,x5,[x1]
stp x4,x5,[x2]
ldp x6,x7,[x2]
stp x6,x7,[x1]
ldr q0,[x1]
str q0,[x2]
ldr q1,[x2]
str q1,[x1]
ldar x8,[x1]
stlr x8,[x2]
ldar x9,[x2]
stlr x9,[x1]
ldr x10,[x1,#16]
str x10,[x2,#16]
ldr x11,[x2,#16]
str x11,[x1,#16]
sub x19,x19,#1
cbnz x19, #-68
b .
