#!/usr/bin/env bash
# Builds the Tailscale relay library (modules/tailscale/go) with gomobile and
# unpacks it where the Android module expects it:
#   modules/tailscale/android/libs/tsrelay.jar        Java bindings
#   modules/tailscale/android/src/main/jniLibs/<abi>/  libgojni.so
#
# Usage: build-tsrelay.sh <path to applications/mobile>
# Needs Go, ANDROID_HOME and an NDK. ABIs come from ANDROID_ABIS
# (comma-separated, default arm64-v8a).
set -euo pipefail

mobile=$(cd "$1" && pwd)
module="$mobile/modules/tailscale"
abis="${ANDROID_ABIS:-arm64-v8a}"

if [ -z "${ANDROID_NDK_HOME:-}" ] || [ ! -d "${ANDROID_NDK_HOME:-}" ]; then
  if [ -n "${ANDROID_NDK_LATEST_HOME:-}" ] && [ -d "$ANDROID_NDK_LATEST_HOME" ]; then
    export ANDROID_NDK_HOME="$ANDROID_NDK_LATEST_HOME"
  else
    ANDROID_NDK_HOME=$(ls -d "$ANDROID_HOME"/ndk/* 2>/dev/null | sort -V | tail -1)
    export ANDROID_NDK_HOME
  fi
fi
echo "NDK: ${ANDROID_NDK_HOME:?no Android NDK found}"

targets=""
IFS=',' read -ra abi_list <<< "$abis"
for abi in "${abi_list[@]}"; do
  case "$abi" in
    arm64-v8a) target=android/arm64 ;;
    armeabi-v7a) target=android/arm ;;
    x86_64) target=android/amd64 ;;
    x86) target=android/386 ;;
    *) echo "Unknown ABI: $abi" >&2; exit 1 ;;
  esac
  targets="${targets:+$targets,}$target"
done
echo "gomobile targets: $targets"

cd "$module/go"
go version
go mod tidy
go mod verify

xmobile=$(go list -m -f '{{.Version}}' golang.org/x/mobile)
go install "golang.org/x/mobile/cmd/gomobile@$xmobile" "golang.org/x/mobile/cmd/gobind@$xmobile"
export PATH="$(go env GOPATH)/bin:$PATH"
gomobile init

out=$(mktemp -d)
# -checklinkname=0: anet reaches into the net package with go:linkname.
# max-page-size: 16 KB pages, required on newer Android devices.
CGO_LDFLAGS="-Wl,-z,max-page-size=16384" gomobile bind \
  -target="$targets" \
  -androidapi 24 \
  -trimpath \
  -ldflags="-s -w -checklinkname=0" \
  -o "$out/tsrelay.aar" \
  .

unzip -q "$out/tsrelay.aar" -d "$out/aar"
mkdir -p "$module/android/libs"
cp "$out/aar/classes.jar" "$module/android/libs/tsrelay.jar"
rm -rf "$module/android/src/main/jniLibs"
cp -r "$out/aar/jni" "$module/android/src/main/jniLibs"
rm -rf "$out"

ls -la "$module/android/libs"
find "$module/android/src/main/jniLibs" -name '*.so' -exec ls -la {} \;
