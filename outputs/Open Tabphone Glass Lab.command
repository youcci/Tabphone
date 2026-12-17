#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
set -eu
cd "$(dirname "$0")"
export LAB_GUEST_VERSION=0.3.1 LAB_SYSTEM_MIB=3840 LAB_CLOCK_DIVISOR=8
exec "./Open Tabphone Lab.command" "$@"
