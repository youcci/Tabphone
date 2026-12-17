mov w3, #7
mov w4, #3
mov w5, #2
dup v2.4h,w5
scvtf h0,w3
ucvtf h1,w4
scvtf h6,h2
fmadd h7,h0,h1,h6
fdiv h8,h7,h1
umov x9,v8.d[0]
umov x10,v7.d[0]
mrs x11, fpsr
b .-32
