s=s.replace('profAt=now;', '''console.log('jit',JSON.stringify(j).slice(0,830));
    profAt=now;''')
s=s.replace("console.log('jit',JSON.stringify(j).slice(0,830));","console.log('jit',JSON.stringify(j).slice(0,830));console.log('jit',JSON.stringify(j).slice(815));")
