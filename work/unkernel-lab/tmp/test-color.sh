set -eu
export METAL_COMPILER=${1:-../metal-bridge/target/wasm32-unknown-unknown/release/tabphone_metal.wasm}
node ../app/check-fixed.mjs ../inputs/data.img
