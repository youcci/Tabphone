#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
set -euo pipefail
cd "$(dirname "$0")"
cargo +nightly-2026-10-25 build --locked --release -Zbuild-std=std,panic_abort --target wasm32-unknown-unknown
