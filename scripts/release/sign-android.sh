#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 3 ]; then
  echo 'Usage: bash scripts/release/sign-android.sh UNSIGNED.aab SIGNED.aab BUNDLETOOL.jar' >&2
  exit 2
fi
: "${SECOND_BRAIN_ANDROID_KEYSTORE:?Set the path to the Play upload keystore}"
: "${SECOND_BRAIN_ANDROID_KEY_ALIAS:?Set the Play upload key alias}"
: "${SECOND_BRAIN_ANDROID_STORE_PASSWORD:?Set the keystore password}"
: "${SECOND_BRAIN_ANDROID_KEY_PASSWORD:?Set the upload key password}"

unsigned="$1"
destination="$2"
bundletool="$3"
for input in "$unsigned" "$SECOND_BRAIN_ANDROID_KEYSTORE" "$bundletool"; do
  if [ ! -f "$input" ] || [ ! -r "$input" ]; then
    echo 'The unsigned bundle, upload keystore, and bundletool JAR must be readable files.' >&2
    exit 2
  fi
done
if [ -e "$destination" ] || [ -L "$destination" ]; then
  echo 'Choose a new path for the signed bundle.' >&2
  exit 2
fi

staging="$(mktemp -d "$(dirname -- "$destination")/.second-brain-sign.XXXXXXXX")"
trap 'rm -rf -- "$staging"' EXIT
archive="$staging/unsigned.aab"
signed="$staging/signed.aab"
cp -- "$unsigned" "$archive"
repository="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
python3 - "$archive" "$repository" <<'PY'
from pathlib import Path
import re
import sys
from zipfile import ZipFile

with ZipFile(sys.argv[1]) as bundle:
    names = bundle.namelist()
    if len(names) != len(set(names)) or not {"BundleConfig.pb", "base/manifest/AndroidManifest.xml"}.issubset(names):
        sys.exit("Choose an unsigned Android App Bundle built by Gradle.")
    if any(name != "base/manifest/AndroidManifest.xml" and name.endswith("/manifest/AndroidManifest.xml")
           for name in names):
        sys.exit("The Android App Bundle contains an unexpected feature module.")
    if any(re.fullmatch(r"META-INF/(SIG-[^/]+|[^/]+\.(SF|RSA|DSA|EC))", name, re.I) for name in names):
        sys.exit("The input already has a signature. Build a new unsigned bundle.")
    repository = Path(sys.argv[2])
    for member, source in (
        ("base/assets/privacy.html", "docs/privacy/privacy.html"),
        ("base/assets/sample-replay.json", "shared/src/demo/sample-replay.json"),
        ("base/assets/sample-storyboard.json", "shared/src/demo/sample-storyboard.json"),
        ("base/res/raw/sample_replay_video.mp4", "mobile/demo/res/raw/sample_replay_video.mp4"),
    ):
        expected = (repository / source).read_bytes()
        if member not in names or bundle.getinfo(member).file_size != len(expected) or bundle.read(member) != expected:
            sys.exit(f"{member} in the Android App Bundle differs from the release checkout.")
PY

java_preflight=(env -u SECOND_BRAIN_ANDROID_STORE_PASSWORD -u SECOND_BRAIN_ANDROID_KEY_PASSWORD java)
"${java_preflight[@]}" -jar "$bundletool" dump manifest --bundle="$archive" > "$staging/manifest.xml"
python3 - "$staging/manifest.xml" <<'PY'
import sys
from xml.etree import ElementTree

android = "{http://schemas.android.com/apk/res/android}"
manifest = ElementTree.parse(sys.argv[1]).getroot()
app = manifest.find("application")
sdk = manifest.find("uses-sdk")
if manifest.get("package") != "org.learnablelabs.secondbrain" or app is None or sdk is None:
    sys.exit("The Android App Bundle does not declare the Second Brain application and SDK.")
if (sdk.get(android + "minSdkVersion"), sdk.get(android + "targetSdkVersion")) != ("26", "36"):
    sys.exit("The Android App Bundle has unexpected SDK levels.")
if any(permission.tag.startswith("uses-permission")
       and permission.get(android + "name") == "android.permission.INTERNET" for permission in manifest):
    sys.exit("The Android App Bundle declares Internet permission.")
if (app.get(android + "allowBackup"), app.get(android + "fullBackupContent"),
    app.get(android + "dataExtractionRules")) != ("false", "false", "@xml/local_data_rules"):
    sys.exit("The Android App Bundle is missing its local data backup controls.")
if app.get(android + "debuggable", "false") != "false":
    sys.exit("The Android App Bundle permits debugging.")
PY
"${java_preflight[@]}" --class-path "$bundletool" "$repository/scripts/release/VerifyAndroidBackupRules.java" "$archive"
"${java_preflight[@]}" -jar "$bundletool" validate --bundle="$archive"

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
