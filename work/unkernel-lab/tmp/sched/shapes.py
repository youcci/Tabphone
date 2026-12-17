exec(open('stage-map.py').read().split("categories={")[0])
def show(suffix,cat='ObjC messaging'):
    start,end=next((x,y) for x,y,z in json.load(open('tmp/ios-stages.json'))[suffix] if z==cat)
    size=end-start
    b=b''.join(page(files[suffix][0],x) for x in range(start&~4095,(end+4095)&~4095,4096))[start%4096:][:size]
    k=b.index(b'__text\0')
    n,a=struct.unpack_from('<QI',b,k+40)
    print(n,a-start,a%4096);a=a-start
    b=b[a:a+min(512,n)]
    d=subprocess.check_output(['/opt/homebrew/opt/llvm/bin/llvm-mc','--triple=arm64-apple-darwin','--mattr=+pauth','--disassemble'],input=''.join('0x%02x '%c for c in b).encode(),stderr=subprocess.DEVNULL).decode().splitlines()
    print(cat,'code bytes',len(b))
    print(' '.join(t.strip().split()[0] for t in d if t.strip())[:340])
show('.03')
show('.01')
