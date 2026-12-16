#!/usr/bin/env bash
# The CI run of the test (.github/workflows/e2e-annotation-sync.yml), inside
# the Android emulator runner, so the command is one line of its script.
set -euo pipefail
python3 e2e/annotation-sync/run.py --image storyteller-e2e:local --out e2e-out \
  --koreader "$KOREADER_DIR" --plugin storyteller.koplugin \
  --crossink crossink --x3-program x3/program \
  --apk apk/app-release.apk --package "$CUSTOM_ANDROID_PACKAGE"
