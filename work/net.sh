export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
mount -t proc proc /proc
mount -t sysfs sysfs /sys
mount -t tmpfs tmpfs /tmp
ip link set lo up
ip link set eth0 up
ip address add 10.0.2.15/24 dev eth0
ip address show eth0
busybox ping -c1 -W1 10.0.2.2
ip neigh
socat TCP-LISTEN:27042,reuseaddr,fork EXEC:/usr/bin/cat &
sleep 0.1
echo TEST-$((2026+27))
