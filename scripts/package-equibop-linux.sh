#!/bin/sh
# Build the native Linux host for this machine using Equibop's locked dependencies.
set -eu
cd "$(dirname "$0")/../vendor/Equibop"

case "$(uname -s):$(uname -m)" in
    Linux:x86_64) arch=x64 ;;
    Linux:aarch64) arch=arm64 ;;
    *) echo "Expected a Linux x64 or arm64 build host." >&2; exit 1 ;;
esac

addon=node_modules/@vencord/venmic
(
    cd "$addon"
    bun run configure
    cmake --build build --target venmic-addon --parallel "${CMAKE_BUILD_PARALLEL_LEVEL:-4}"
)

# Upstream tries to copy prebuilds for both architectures and removes prior
# outputs first. Stage the local binary between the two steps of package:dir.
echo "Equibop may warn about missing venmic prebuilds; staging Equimic after bundling."
bun run build
cp --remove-destination "$addon/build/Release/venmic-addon.node" "static/dist/venmic-$arch.node"
bun run electron-builder --dir

output=dist/linux-unpacked
if [ "$arch" = arm64 ]; then output=dist/linux-arm64-unpacked; fi
# Use the build dependency's Electron; the packaged app disables runAsNode.
ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron -e '
    const { PatchBay } = require(process.argv[1]);
    if (typeof PatchBay !== "function" || typeof PatchBay.hasPipeWire !== "function")
        throw new Error("Packaged Equimic lacks the expected PatchBay API");
    console.log("Packaged Equimic loaded. PipeWire detected:", PatchBay.hasPipeWire());
' "$PWD/$output/resources/app.asar/static/dist/venmic-$arch.node"
