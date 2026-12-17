set -eu
umask 077
node pathentry/check.mjs stretch/{prism,wordmap,wordmap,prism,prism,wordmap}.html >pathentry/bench.log 2>&1 || { tail -15 pathentry/bench.log|cut -c1-180; exit 1; }
cat pathentry/bench.log
