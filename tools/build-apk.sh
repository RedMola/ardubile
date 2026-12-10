#!/usr/bin/env bash
# Build the web app, copy it into the Android project and build the APK.
# Needs: node, JDK 17, Android SDK (platform 34, build-tools 34), Gradle 8.x.
set -euo pipefail
cd "$(dirname "$0")/.."

npm run build
rm -rf android/app/src/main/assets/www
mkdir -p android/app/src/main/assets/www
cp -r dist/. android/app/src/main/assets/www/

GRADLE=${GRADLE:-gradle}
"$GRADLE" -p android assembleRelease --no-daemon
mkdir -p build
cp android/app/build/outputs/apk/release/app-release.apk build/arduboy-emulator.apk
ls -lh build/arduboy-emulator.apk
