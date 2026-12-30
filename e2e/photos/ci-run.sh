#!/usr/bin/env bash
set -euo pipefail
python3 e2e/photos/run.py --image ghcr.io/andre5542/storyteller:latest --out e2e-out \
  --koreader "$KOREADER_DIR" --plugin storyteller.koplugin \
  --crossink crossink --x3-program .pio/build/simulator/program \
  --apk applications/mobile/android/app/build/outputs/apk/release/app-release.apk --package "$CUSTOM_ANDROID_PACKAGE"
