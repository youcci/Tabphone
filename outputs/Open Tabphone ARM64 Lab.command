#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
set -eu
cd "$(dirname "$0")"
export LAB_GUEST_VERSION=0.3.1 LAB_SYSTEM_MIB=3840 LAB_CLOCK_DIVISOR=1
export LAB_CPUS=8 LAB_FAST=1 LAB_JIT_BUDGET=65536 LAB_PROFILE=0 LAB_REFRESH_HZ=30
exec "./Open Tabphone Lab.command" "$@"
