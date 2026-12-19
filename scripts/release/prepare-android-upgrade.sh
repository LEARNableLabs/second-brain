#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 3 ]; then
  printf 'Usage: %s <earlier debug APK> <candidate debug APK> <new output directory>\n' "$0" >&2
  exit 2
fi

earlier=$1
candidate=$2
output=$3
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}
if [ -z "$sdk" ]; then
  printf 'Set ANDROID_HOME to the Android SDK directory.\n' >&2
  exit 2
fi
tools="$sdk/build-tools/35.0.0"
if [ -e "$output" ] || [ -L "$output" ]; then
  printf 'The output directory already exists. Choose a new directory.\n' >&2
  exit 2
fi

for apk in "$earlier" "$candidate"; do
  metadata=$("$tools/aapt2" dump badging "$apk")
  if ! grep -q "^package: name='org.learnablelabs.secondbrain' " <<< "$metadata"; then
    printf 'Expected a Second Brain APK: %s\n' "$apk" >&2
    exit 2
  fi
done

scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
export SECOND_BRAIN_UPGRADE_TEST_PASSWORD
SECOND_BRAIN_UPGRADE_TEST_PASSWORD=$(openssl rand -hex 24)
keytool -genkeypair -noprompt -storetype PKCS12 -keyalg RSA -keysize 2048 -validity 2 \
  -alias upgrade-check -dname 'CN=Second Brain Android upgrade check' -keystore "$scratch/key.p12" \
  -storepass:env SECOND_BRAIN_UPGRADE_TEST_PASSWORD

sign_test_copy() {
  "$tools/apksigner" sign --ks "$scratch/key.p12" --ks-key-alias upgrade-check \
    --ks-pass env:SECOND_BRAIN_UPGRADE_TEST_PASSWORD --v4-signing-enabled false \
    --out "$2" "$1"
  "$tools/apksigner" verify "$2"
}

sign_test_copy "$earlier" "$scratch/earlier.apk"
sign_test_copy "$candidate" "$scratch/candidate.apk"
mkdir -- "$output"
mv -- "$scratch/earlier.apk" "$scratch/candidate.apk" "$output/"
