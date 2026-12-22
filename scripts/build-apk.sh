#!/usr/bin/env bash
# Build the Tweller Bookings Android APK (Capacitor app in mobile/).
# Works in a fresh Linux box / cloud session: installs JDK 17 + Android SDK
# if missing (needs dl.google.com reachable), syncs, builds a debug-signed
# (sideloadable) APK, and prints its versionName/versionCode via aapt.
# Output: dist/tweller-bookings-<version>.apk
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/android-sdk}"
[ -d /opt/android-sdk ] && export ANDROID_HOME=/opt/android-sdk
JDK=/usr/lib/jvm/java-17-openjdk-amd64

if [ ! -x "$JDK/bin/java" ]; then
  echo "[build-apk] installing JDK 17"; (sudo -n true 2>/dev/null && SUDO=sudo || SUDO=)
  $SUDO apt-get update -qq && $SUDO apt-get install -y -qq openjdk-17-jdk-headless unzip
fi
export JAVA_HOME="$JDK" PATH="$JDK/bin:$PATH"

if [ ! -x "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" ]; then
  echo "[build-apk] installing Android command-line tools"
  mkdir -p "$ANDROID_HOME/cmdline-tools"; tmp="$(mktemp -d)"
  curl -fsSo "$tmp/clt.zip" https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip
  unzip -q "$tmp/clt.zip" -d "$tmp" && mv "$tmp/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest"
fi
SDKM="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"
if [ ! -d "$ANDROID_HOME/platforms/android-34" ] || [ ! -d "$ANDROID_HOME/build-tools/34.0.0" ]; then
  yes | "$SDKM" --licenses >/dev/null 2>&1 || true
  "$SDKM" "platforms;android-34" "build-tools;34.0.0" "platform-tools"
fi

cd "$ROOT/mobile"
npm install
[ -d android ] || npm run android:init
echo "sdk.dir=$ANDROID_HOME" > android/local.properties
npm run android:sync          # also stamps versionName/versionCode
(cd android && ./gradlew assembleDebug --no-daemon -q)

VER="$(node -p "require('./package.json').version")"
mkdir -p "$ROOT/dist"
OUT="$ROOT/dist/tweller-bookings-$VER.apk"
cp android/app/build/outputs/apk/debug/app-debug.apk "$OUT"
"$(ls -d "$ANDROID_HOME"/build-tools/*/ | tail -1)aapt" dump badging "$OUT" | grep -E "^package:"
echo "[build-apk] $OUT"
