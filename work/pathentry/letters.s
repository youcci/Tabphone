ldrb w6,[x1]
ldrh w6,[x2,x6,lsl #1]
add w6,w6,w6,lsl #8
ldrb w7,[x1,#1]
ldrh w7,[x2,x7,lsl #1]
add w6,w6,w7
add w6,w6,w6,lsl #8
ldrb w7,[x1,#2]
ldrh w7,[x2,x7,lsl #1]
add w6,w6,w7
add w6,w6,w6,lsl #8
ldrb w7,[x1,#3]
ldrh w7,[x2,x7,lsl #1]
add x9,x9,x6
sub x9,x9,x7
add x1,x1,#4
cmp x1,x3
b.lo #-68
adc x10,x10,xzr
mov x1,x4
b #-80
