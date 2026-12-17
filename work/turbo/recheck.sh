#!/bin/zsh
while kill -0 72089 2>/dev/null; do sleep 2; done
zsh turbo/rust.sh >turbo/native.log 2>&1
grep 'test result:' turbo/native.log
