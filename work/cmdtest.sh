export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
mount -t proc proc /proc
mount -t sysfs sysfs /sys
mount -t tmpfs tmpfs /tmp
mount -t tmpfs tmpfs /run
mkdir -p /dev/shm /dev/pts
mount -t tmpfs tmpfs /dev/shm
mount -t devpts devpts /dev/pts
ip link set lo up
ip link set eth0 up
ip address add 10.0.2.15/24 dev eth0
mount -t ext4 /dev/vda /data
ls /data/root/bin
ikernel --root /data/root /bin/df -h
ikernel --root /data/root /usr/bin/vm_stat
echo VMSTAT=$?
ikernel --root /data/root /bin/ps -L
echo PS=$?
ikernel --root /data/root /usr/bin/nfsstat -s
echo NFS=$?
ikernel --root /data/root /sbin/mount
echo STATUS=$? GUEST-END
