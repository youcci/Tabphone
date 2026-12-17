set -eu
umask 077
for i in {1..130};do
 if grep -q 'lookuppair built' lookup/build.log;then break;fi
 sleep 1
done
node lookup/micro.mjs stretch/{stacklink,lookupboth,lookupread,lookuppair,lookuppair,lookupread,lookupboth,stacklink,lookupread,stacklink,lookuppair,lookupboth}.html >lookup/micro.log 2>&1 || { tail -19 lookup/micro.log|cut -c1-152;exit 1; }
tail -6 lookup/micro.log
zsh lookup/run.sh lookupboth-first stacklink-first
