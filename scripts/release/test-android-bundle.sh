#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -lt 4 ] || [ "$#" -gt 5 ]; then
  echo 'Usage: bash scripts/release/test-android-bundle.sh BUNDLETOOL.jar UNSIGNED.aab REPLAY.mp4 DIAGNOSTICS [GUIDED-REPLAY.mp4]' >&2
  exit 2
fi

tool="$1"
unsigned="$2"
replay="$3"
diagnostics="$4"
guided_args=()
if [ "$#" -eq 5 ]; then guided_args=(--guided-phone-replay "$5"); fi
release_scripts="$(dirname -- "$0")"
adb_path="$(realpath -- "$(command -v adb)")"
staging="$(mktemp -d)"
trap 'rm -rf -- "$staging"' EXIT
umask 077

export SECOND_BRAIN_ANDROID_KEYSTORE="$staging/verification.p12"
export SECOND_BRAIN_ANDROID_KEY_ALIAS=verification
export SECOND_BRAIN_ANDROID_STORE_PASSWORD="$(openssl rand -hex 24)"
export SECOND_BRAIN_ANDROID_KEY_PASSWORD="$SECOND_BRAIN_ANDROID_STORE_PASSWORD"
printf '%s\n' "$SECOND_BRAIN_ANDROID_STORE_PASSWORD" > "$staging/password"
keytool -genkeypair -noprompt -storetype PKCS12 -keyalg RSA -keysize 2048 -validity 2 \
  -alias "$SECOND_BRAIN_ANDROID_KEY_ALIAS" -dname 'CN=Second Brain bundle smoke test' \
  -keystore "$SECOND_BRAIN_ANDROID_KEYSTORE" -storepass:env SECOND_BRAIN_ANDROID_STORE_PASSWORD

bash "$release_scripts/sign-android.sh" "$unsigned" "$staging/test-signed.aab"
java -jar "$tool" validate --bundle="$staging/test-signed.aab"
java -jar "$tool" get-device-spec --adb="$adb_path" --output="$staging/device.json"
java -jar "$tool" build-apks --bundle="$staging/test-signed.aab" --output="$staging/release.apks" \
  --device-spec="$staging/device.json" --ks="$SECOND_BRAIN_ANDROID_KEYSTORE" \
  --ks-key-alias="$SECOND_BRAIN_ANDROID_KEY_ALIAS" \
  --ks-pass="file:$staging/password" --key-pass="file:$staging/password"

python3 "$release_scripts/test-android.py" "$staging/release.apks" \
  --bundletool "$tool" --bundle-device-spec "$staging/device.json" \
  --phone-replay "$replay" --diagnostics "$diagnostics" "${guided_args[@]}"
