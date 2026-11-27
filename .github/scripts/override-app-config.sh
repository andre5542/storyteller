#!/usr/bin/env bash
# Wraps upstream app.config.ts so this build gets its own app ID, name and
# version, and can be installed next to the Play Store app. Expo only loads
# this one file, so the upstream default export is renamed and a wrapper is
# appended. Values come from CUSTOM_* environment variables at prebuild time.
set -euo pipefail
cd "$1"
if [ "$(grep -c '^export default (' app.config.ts)" != "1" ]; then
  echo "::error::app.config.ts changed upstream; update override-app-config.sh" >&2
  exit 1
fi
sed -i 's/^export default (/const upstreamConfig = (/' app.config.ts
cat >> app.config.ts <<'TS'

// Added by .github/scripts/override-app-config.sh (not part of upstream)
export default (context: ConfigContext): ExpoConfig => {
  const config = upstreamConfig(context)
  const env = process.env
  return {
    ...config,
    name: env["CUSTOM_APP_NAME"] || config.name,
    version: `${config.version}${env["CUSTOM_VERSION_SUFFIX"] ?? ""}`,
    android: {
      ...config.android,
      package: env["CUSTOM_ANDROID_PACKAGE"] || config.android?.package,
      ...(env["CUSTOM_VERSION_CODE"]
        ? { versionCode: Number(env["CUSTOM_VERSION_CODE"]) }
        : {}),
    },
  }
}
TS
echo "app.config.ts wrapped: package=${CUSTOM_ANDROID_PACKAGE:-unchanged}"
