# SPDX-License-Identifier: AGPL-3.0-only
"""Index selected executable file ranges for a private 24B156 profiling build.
Uses debugfs in read-only mode. Only file numbers, offsets and category
labels leave the process. Never include the private map in a site release.
"""
import json
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys

cache_dir = '/root/System/Cryptexes/OS/System/Library/Caches/com.apple.dyld'
debugfs = shutil.which('debugfs') or '/opt/homebrew/opt/e2fsprogs/sbin/debugfs'
disk = Path(sys.argv[1]).resolve(strict=True)
fs = disk.open('rb')

def debug(cmd):
    return subprocess.check_output([debugfs, '-R', cmd, str(disk)], stderr=subprocess.DEVNULL)

def require(condition):
    if not condition:
        raise ValueError('Unrecognized 24B156 cache layout')

def page(inode, offset):
    require(offset % 4096 == 0)
    block = int(debug(f'bmap <{inode}> {offset//4096}').strip())
    require(block > 0)
    return os.pread(fs.fileno(),4096,block*4096)

require(re.search(rb'Block size:\s+4096\s',debug('stats')))
files = re.findall(rb'^\s*(\d+)\s+100755 .*?\s+(\d+)\s+\d+-\S+\s+\S+\s+dyld_shared_cache_arm64e(\.\d+)?\s*$',debug('ls -l '+cache_dir),re.M)
files = {suffix.decode(): (int(ino),int(size)) for ino,size,suffix in files}
require('' in files and '.01' in files)
inode,size=files['']
require(0<size<=8*1024*1024)
main=debug(f'cat <{inode}>')
require(len(main)==size and main.startswith(b'dyld_v1  arm64e'))
start,count=struct.unpack_from('<II',main,0x1c0)
require(0<count<=10000 and start+count*32<=size)
categories={
    'UIKitCore':'UIKit', 'UIKit':'UIKit', 'SwiftUI':'SwiftUI', 'SwiftUICore':'SwiftUI',
    'QuartzCore':'QuartzCore','CoreGraphics':'CoreGraphics','CoreImage':'CoreImage',
    'Metal':'Metal','MetalTools':'Metal','MetalPerformanceShaders':'Metal',
    'RenderBox':'RenderBox','IOSurface':'IOSurface','libobjc.A.dylib':'ObjC runtime',
    'CoreFoundation':'CoreFoundation','Foundation':'Foundation',
    'libswiftCore.dylib':'Swift runtime','libdispatch.dylib':'dispatch',
    'libsystem_malloc.dylib':'allocation','libsystem_platform.dylib':'platform',
    'libsystem_pthread.dylib':'pthread','libsystem_kernel.dylib':'system calls',
    'libsystem_c.dylib':'C library','libc++.1.dylib':'C++ library','dyld':'loader',
    'CoreText':'CoreText','ImageIO':'ImageIO','libicucore.A.dylib':'ICU',
    'IOKit':'IOKit','libxpc.dylib':'XPC','SpringBoard':'SpringBoard',
    'SpringBoardHome':'SpringBoard','SpringBoardFoundation':'SpringBoard',
    'BackBoardServices':'BackBoard','FrontBoardServices':'FrontBoard'
}
images={}
if '--ui' in sys.argv[2:]:
    categories.update({
        'IconServices':'IconServices', 'IconServicesAgent':'IconServices',
        'BaseBoard':'BaseBoard', 'BoardServices':'BoardServices', 'FrontBoard':'FrontBoard',
        'SpringBoardUI':'SpringBoard UI', 'SpringBoardUIServices':'SpringBoard UI',
        'CoreUI':'CoreUI','CoreSVG':'CoreSVG','CoreImage':'CoreImage','CoreMaterial':'CoreMaterial',
        'AppSupport':'AppSupport','GraphicsServices':'GraphicsServices',
        'Accelerate':'Accelerate','vImage':'vImage','libvDSP.dylib':'vDSP',
        'libswiftDispatch.dylib':'Swift dispatch','libswiftFoundation.dylib':'Swift Foundation',
        'libswift_Concurrency.dylib':'Swift concurrency','libsystem_blocks.dylib':'blocks',
    })
for index in range(count):
    base,pos=struct.unpack_from('<Q16xI',main,start+index*32)
    require(pos<size)
    name=main[pos:main.index(0,pos)].decode().split('/')[-1]
    category=categories.get(name)
    if re.fullmatch(r'libobjcMsgSend\d*\.dylib',name):
        category='ObjC messaging'
    if category:images[base]=category

result={}
for suffix,(ino,size) in sorted(files.items()):
    header=page(ino,0)
    require(header.startswith(b'dyld_v1  arm64e'))
    pos,n=struct.unpack_from('<II',header,16)
    require(n<=32 and pos+n*32<=4096)
    for j in range(n):
        addr,length,offset,_,prot=struct.unpack_from('<QQQII',header,pos+j*32)
        if not prot&4: continue
        require(offset+length<=size)
        for base,label in sorted(images.items()):
            if not addr<=base<addr+length:continue
            foff=base-addr+offset
            mh=page(ino,foff)
            require(mh[:4]==b'\xcf\xfa\xed\xfe')
            cmd,cmdlen,name,vaddr,vsize=struct.unpack_from('<II16sQQ',mh,32)
            require(cmd==25 and cmdlen>=72 and name.rstrip(b'\0')==b'__TEXT' and vaddr==base)
            require(vsize>0 and vsize<=addr+length-base)
            result.setdefault(suffix,[]).append([foff,foff+vsize,label])
require(sum(map(len,result.values()))==len(images)>20)
for ranges in result.values():
    ranges.sort()
    require(all(a[1]<=b[0] for a,b in zip(ranges,ranges[1:])))
json.dump(result,sys.stdout,separators=(',',':'))
