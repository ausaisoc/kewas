#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
export PATH="$(dirname "$(rustup which --toolchain nightly cargo)"):$PATH"
# Invoke nightly directly, including on Homebrew where cargo isn't a rustup shim.
sed 's/cargo +nightly/cargo/g' vendor/tinyasr/web/build.sh >vendor/tinyasr/web/rebuild.sh
bash vendor/tinyasr/web/rebuild.sh
mkdir -p src/generated/tiny
cp vendor/tinyasr/web/*.wasm src/generated/tiny/
