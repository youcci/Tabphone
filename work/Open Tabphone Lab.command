#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
set -eu
cd "$(dirname "$0")"
if [[ -d unkernel-lab ]]; then
    cd unkernel-lab
else
    cd ../work/unkernel-lab
fi
export PATH="/opt/homebrew/opt/node@24/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if [[ "${1:-}" == --check ]]; then
    node --input-type=module -e 'import {serve} from "./server.mjs";const {server,url}=await serve();try { const response=await fetch(url); if(!response.ok) throw Error(response.status); console.log("Lab assets ready"); } finally {server.close()}'
    exit 0
fi
if [[ -r ../inputs/rootfs.img && -r ../inputs/data.img ]]; then
    echo "For system boot, drag rootfs.img and data.img into Chrome. Include Image for comparison mode."
    /usr/bin/open ../inputs
fi
exec node server.mjs --open
