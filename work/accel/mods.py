exec(open('mapping.py').read().split('ip=')[0])
cache=sp.check_output([debug,'-R','cat /root/System/Cryptexes/OS/System/Library/Caches/com.apple.dyld/dyld_shared_cache_arm64e',image],stderr=sp.DEVNULL)
exec(open('graphics/hot.py').read().split("if __name__")[0].replace("cache=open('graphics/maincache','rb').read()", ""))
libs=collections.Counter()
hot=collections.Counter()
paths=collections.Counter()
for f in glob.glob('perf/'+sys.argv[1]+'-?.json'):
 items=json.load(open(f))['nodes']
 parent={i:n for n in items for i in n.get('children',[])}
 for n in items:
  z=n
  while z:
   name=z['callFrame']['functionName']
   m=re.match(r'r[01]_([0-9a-f]+)',name)
   if m:
    pc=int(m[1],16)
    libs[lib(pc)]+=n['hitCount']
    hot[pc]+=n['hitCount']
    break
   z=parent.get(z['id'])
  if not z:paths[n['callFrame']['functionName']]+=n['hitCount']
print(libs.most_common(15))
print(' '.join(f'{hex(pc)}:{lib(pc)}:{count}' for pc,count in hot.most_common(13)))
for pc,count in paths.most_common(12):print(pc[:84],count)
