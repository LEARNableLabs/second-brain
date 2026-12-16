#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo 'Usage: bash scripts/release/sign-android.sh UNSIGNED.aab SIGNED.aab' >&2
  exit 2
fi
: "${SECOND_BRAIN_ANDROID_KEYSTORE:?Set the path to the Play upload keystore}"
: "${SECOND_BRAIN_ANDROID_KEY_ALIAS:?Set the Play upload key alias}"
: "${SECOND_BRAIN_ANDROID_STORE_PASSWORD:?Set the keystore password}"
: "${SECOND_BRAIN_ANDROID_KEY_PASSWORD:?Set the upload key password}"

unsigned="$1"
destination="$2"
if [ ! -f "$unsigned" ] || [ ! -f "$SECOND_BRAIN_ANDROID_KEYSTORE" ]; then
  echo 'The unsigned bundle and upload keystore must be readable files.' >&2
  exit 2
fi
if [ -e "$destination" ] || [ -L "$destination" ]; then
  echo 'Choose a new path for the signed bundle.' >&2
  exit 2
fi

staging="$(mktemp -d "$(dirname -- "$destination")/.second-brain-sign.XXXXXXXX")"
trap 'rm -rf -- "$staging"' EXIT
archive="$staging/unsigned.aab"
signed="$staging/signed.aab"
cp -- "$unsigned" "$archive"
python3 - "$archive" <<'PY'
import re
import sys
from zipfile import ZipFile

with ZipFile(sys.argv[1]) as bundle:
    names = bundle.namelist()
    if len(names) != len(set(names)) or not {"BundleConfig.pb", "base/manifest/AndroidManifest.xml"}.issubset(names):
        sys.exit("Choose an unsigned Android App Bundle built by Gradle.")
    if any(re.fullmatch(r"META-INF/(SIG-[^/]+|[^/]+\.(SF|RSA|DSA|EC))", name, re.I) for name in names):
        sys.exit("The input already has a signature. Build a new unsigned bundle.")
PY

keystore=(-keystore "$SECOND_BRAIN_ANDROID_KEYSTORE" -storepass:env SECOND_BRAIN_ANDROID_STORE_PASSWORD)
jarsigner "${keystore[@]}" -keypass:env SECOND_BRAIN_ANDROID_KEY_PASSWORD \
  -signedjar "$signed" "$archive" "$SECOND_BRAIN_ANDROID_KEY_ALIAS"
jarsigner -verify -strict "${keystore[@]}" "$signed" "$SECOND_BRAIN_ANDROID_KEY_ALIAS"
# Publish locally only after verification. Exclusive creation preserves an existing release file.
python3 - "$signed" "$destination" <<'PY'
import os
import sys

try:
    os.link(sys.argv[1], sys.argv[2])
except FileExistsError:
    sys.exit("Choose a new path for the signed bundle.")
PY
printf 'Verified signed bundle at %s\n' "$destination"
