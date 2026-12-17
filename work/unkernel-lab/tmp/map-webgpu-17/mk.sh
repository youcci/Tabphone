set -eu
d=../../../metal-bridge/target/debug/build
rustc --edition 2024 $(find $d -type d -name out|sed 's/^/-Ldependency=/') --extern metal2vulkan_air=$(ls -t $d/metal2vulkan-air/*/out/libmetal2vulkan_air-*.rlib|head -1) report.rs -o report
