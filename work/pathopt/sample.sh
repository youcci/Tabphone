set -eu
umask 077
for i in {1..50}; do if [[ -f pathopt/full.log ]]; then break; fi; sleep 1; done
WEBGPU=1 LAYERS=1 CYCLES=3 node pathopt/sample.mjs placessample >pathopt/reg.log 2>&1 || { tail -8 pathopt/reg.log;exit 1; }
python3 pathopt/reg.py
