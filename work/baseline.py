# Local diagnostic under the actual host's ARM accelerator. No screen forwarding.
import os,subprocess as sp,threading,sys,time,select,base64,re
from pathlib import Path
os.umask(0o077)
ov=Path('baseline.qcow2')
if not ov.exists(): sp.run(['qemu-img','create','-q','-f','qcow2','-F','raw','-b',str(Path('inputs/data.img').resolve()),str(ov)],check=True)
args=['qemu-system-aarch64','-M','virt,accel=hvf,gic-version=3','-m','2688M','-smp',os.environ.get('NCPU','4'),'-cpu','host','-nic','none','-nodefaults','-no-reboot','-no-shutdown','-display','none','-serial','stdio','-monitor','none','-kernel','inputs/Image','-append','console=ttyAMA0 earlycon=pl011,0x9000000 root=/dev/vdb ro rootfstype=ext4 init=/bin/sh random.trust_cpu=on','-drive','file=inputs/rootfs.img,if=none,readonly=on,format=raw,id=root','-device','virtio-blk-device,drive=root,serial=root','-drive','file='+str(ov)+',if=none,format=qcow2,id=data','-device','virtio-blk-device,drive=data,serial=data']
probe="""import socket,time,struct,hashlib
t=time.monotonic()
for i in range(120):
 try: s=socket.create_connection(('127.0.0.1',27042));break
 except OSError:time.sleep(.25)
else: quit()
def recv(n):
 b=bytearray(n);v=memoryview(b)
 while v:
  x=s.recv_into(v)
  if not x:quit()
  v=v[x:]
 return b
for i in range(120):
 tag,w,h,seq=struct.unpack('<4I',recv(16))
 if tag!=0x42464449:continue
 b=recv(w*h*4)
 print('FRAME',round(time.monotonic()-t,1),w,h,seq,len(set(b[::256])),hashlib.sha256(b).hexdigest()[:10],flush=True)
"""
script="""
export HOME=/root PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin IDROID_PANEL_BIND=0.0.0.0
mount -t proc proc /proc
mount -t sysfs sysfs /sys
for p in /tmp /run /var/log /var/tmp /root;do mount -t tmpfs tmpfs "$p";done
mkdir -p /dev/shm /dev/pts
mount -t tmpfs tmpfs /dev/shm
mount -t devpts devpts /dev/pts
ip link set lo up
cat /sys/block/vda/serial
if [ "$(cat /sys/block/vda/serial)" != data ]; then echo WRONGDRIVE; else mount -t ext4 -o noatime,commit=120 /dev/vda /data; fi
if test -x /data/root/sbin/launchd; then echo OKBASE; else echo NOMOUNT; fi
echo """+base64.b64encode(probe.encode()).decode()+""" | base64 -d >/tmp/frames.py
python3 -u /tmp/frames.py &
(while sleep 3; do echo CPU_TIME; head -1 /proc/stat; echo "System $(cut -d' ' -f1 /proc/uptime) $(ls -d /proc/[0-9]*|wc -l) $(grep MemAvailable /proc/meminfo)"; ps -eo pid,ni,stat,time,comm --sort=-time | head -10; done) &
ikernel --root /data/root --phone-display 640x1384@2 --refresh 10 --panel-port 27042 --guest-env CA_DISABLE_ASYNCHRONOUS=1 --guest-env CA_DISABLE_COMPRESSED_CG_IMAGES=1 /sbin/launchd &
echo LAUNCHED
"""
p=sp.Popen(args,stdin=sp.PIPE,stdout=sp.PIPE,stderr=sp.STDOUT)
t=time.monotonic()
try:
 output='';phase=0
 def send(s):p.stdin.write(s.encode());p.stdin.flush()
 while time.monotonic()-t<110 and p.poll() is None:
  if not select.select([p.stdout],[],[],1)[0]:continue
  b=os.read(p.stdout.fileno(),10000).decode(errors='ignore').replace('\r','');output=(output+b)[-10000:];print(b,end='',flush=True)
  if not phase and '# ' in output:phase=1;send('stty -echo; echo INIT$((13+13))\n')
  if phase==1 and 'INIT26' in output:phase=2;send(script);start=time.monotonic()
  if 'WRONGDRIVE' in output or 'NOMOUNT' in output or 'Kernel panic' in output:break
  if phase==2 and (time.monotonic()-start>float(os.getenv('DURATION','40'))):
   phase=3;send('sync; echo BASEFINISHED\n')
  if 'BASEFINISHED' in output:break
finally:
 if p.poll() is None:p.terminate()
 p.wait(8)
