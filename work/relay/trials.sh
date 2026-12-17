set -eu
umask 077
for i in {1..100}; do if [[ -e relay/link8/vetro_wasm_threads.wasm ]];then break;fi; sleep 1; done
node relay/micro.mjs stretch/{arc,link,stacklink,link8,pairlink,pairlink,link8,stacklink,link,arc,stacklink,pairlink,arc,link8,link}.html >relay/trials.log 2>&1 || { tail -13 relay/trials.log |cut -c1-144;exit 1; }
python3 relay/time.py
