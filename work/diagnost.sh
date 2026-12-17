(while sleep 3; do echo "=== $(cut -d' ' -f1 /proc/uptime) $(grep MemAvailable /proc/meminfo)"; busybox top -bn1|head -13; done) &
