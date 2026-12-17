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
export IDROID_PANEL_BIND=0.0.0.0
(while sleep 3; do echo "=== $(cut -d' ' -f1 /proc/uptime) $(grep MemAvailable /proc/meminfo) $(ls -d /proc/[0-9]* |wc -l) tasks"; done) &
ikernel --root /data/root --panel-port 27042 --refresh 15 --guest-env CA_DISABLE_ASYNCHRONOUS=1 /sbin/launchd
echo STATUS=$? GUEST-END
