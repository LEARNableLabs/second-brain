"""Export a signed Xcode archive locally and check the App Group in the IPA."""

import argparse
from datetime import datetime, timezone
from pathlib import Path
import os
import plistlib
import re
import subprocess
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit


APP = "org.learnablelabs.secondbrain"
SHARE = APP + ".share"
APP_GROUP = "group." + APP
REPOSITORY = Path(__file__).resolve().parents[2]


def command(*args):
    return subprocess.run(args, check=True, stdout=subprocess.PIPE).stdout


def verify_app(bundle, bundle_id, team):
    info = plistlib.loads((bundle / "Info.plist").read_bytes())
    if info.get("CFBundleIdentifier") != bundle_id:
        raise ValueError(f"Expected {bundle_id} in {bundle.name}")
    entitlements = plistlib.loads(command("codesign", "-d", "--entitlements", "-", "--xml", bundle))
    app_id = entitlements.get("application-identifier", "")
    if (entitlements.get("com.apple.developer.team-identifier") != team
            or app_id.partition(".")[2] != bundle_id
            or entitlements.get("get-task-allow", False)
            or entitlements.get("com.apple.security.application-groups") != [APP_GROUP]):
        raise ValueError(f"Unexpected distribution entitlements in {bundle_id}")
    return info, app_id


def verify_resources(app, share):
    manifest = "PrivacyInfo.xcprivacy"
    expected_manifest = plistlib.dumps(plistlib.loads((REPOSITORY / "mobile/ios" / manifest).read_bytes()))
    for bundle in (app, share):
        exported_manifest = plistlib.loads((bundle / manifest).read_bytes())
        if plistlib.dumps(exported_manifest) != expected_manifest:
            raise ValueError(f"The privacy manifest in {bundle.name} differs from the release checkout")

    for relative_path in (
        "docs/privacy/privacy.html",
        "shared/src/demo/sample-replay.json",
        "shared/src/demo/sample-storyboard.json",
        "mobile/demo/res/raw/sample_replay_video.mp4",
    ):
        source = REPOSITORY / relative_path
        if (app / source.name).read_bytes() != source.read_bytes():
            raise ValueError(f"{source.name} in the exported app differs from the release checkout")


def verify_distribution_targets(app_info, share_info):
    for bundle_id, info in ((APP, app_info), (SHARE, share_info)):
        if info.get("CFBundleSupportedPlatforms") != ["iPhoneOS"]:
            raise ValueError(f"The exported target {bundle_id} must be built for iOS devices")

    families = app_info.get("UIDeviceFamily")
    if not isinstance(families, list) or families not in ([1, 2], [2, 1]):
        raise ValueError("The exported app must support both iPhone and iPad")

    extension = share_info.get("NSExtension")
    if not isinstance(extension, dict) or extension.get("NSExtensionPointIdentifier") != "com.apple.share-services":
        raise ValueError("The exported share extension must use the iOS share-services extension point")
    principal = extension.get("NSExtensionPrincipalClass")
    if not isinstance(principal, str) or not re.fullmatch(r"[A-Za-z_][A-Za-z_0-9]*\.ShareViewController", principal):
        raise ValueError("The exported share extension must name its compiled ShareViewController")
    attributes = extension.get("NSExtensionAttributes")
    rule = attributes.get("NSExtensionActivationRule") if isinstance(attributes, dict) else None
    if not isinstance(rule, str) or any(
        f'UTI-CONFORMS-TO "{content_type}"' not in rule
        for content_type in ("public.url", "public.text", "public.json", "public.mpeg-4")
    ):
        raise ValueError("The exported share extension must declare its URL, text, JSON, and MP4 activation rules")


def verify_device_binary(bundle, info):
    name = info.get("CFBundleExecutable")
    if not isinstance(name, str) or name in ("", ".", "..") or Path(name).name != name:
        raise ValueError(f"Missing a valid executable name in {bundle.name}")
    binary = bundle / name
    if not binary.is_file() or binary.is_symlink():
        raise ValueError(f"Missing a packaged executable in {bundle.name}")
    platforms = {parts[-1] for line in command("xcrun", "vtool", "-show-build", binary).decode().splitlines()
                 if (parts := line.split())[:1] == ["platform"]}
    if platforms != {"IOS"} or b"arm64" not in command("xcrun", "lipo", "-archs", binary).split():
        raise ValueError(f"The executable in {bundle.name} must target arm64 iOS devices")
    if b"SECOND_BRAIN_UI_TEST_LIBRARY" in binary.read_bytes():
        raise ValueError(f"The executable in {bundle.name} includes the UI test library override")


def verify_privacy_policy_link(info):
    address = info.get("SecondBrainPrivacyPolicyURL")
    if isinstance(address, str) and len(address.encode()) <= 16_384 and not any(
        character.isspace() for character in address
    ):
        url = urlsplit(address)
        if url.scheme == "https" and url.hostname and url.username is None and url.password is None:
            return
    raise ValueError("Archive the app with SECOND_BRAIN_PRIVACY_POLICY_URL set to the publisher's HTTPS policy URL")


def verify_profile(bundle, bundle_id, team, app_id, method):
    embedded = bundle / "embedded.mobileprovision"
    if not embedded.is_file():
        raise ValueError(f"Missing the provisioning profile in {bundle_id}")
    profile = plistlib.loads(command("security", "cms", "-D", "-i", embedded))
    expires = profile.get("ExpirationDate")
    if not isinstance(expires, datetime) or expires <= datetime.now(timezone.utc).replace(tzinfo=None):
        raise ValueError(f"The provisioning profile in {bundle_id} is expired or has no expiration date")
    entitlements = profile.get("Entitlements", {})
    if (team not in profile.get("TeamIdentifier", [])
            or entitlements.get("application-identifier") != app_id
            or APP_GROUP not in entitlements.get("com.apple.security.application-groups", [])):
        raise ValueError(f"The provisioning profile in {bundle_id} must authorize its App ID and App Group")
    if entitlements.get("get-task-allow", False):
        raise ValueError(f"The provisioning profile in {bundle_id} allows debugging")
    if profile.get("ProvisionsAllDevices", False):
        raise ValueError(f"The provisioning profile in {bundle_id} authorizes all devices")
    if method == "app-store-connect":
        if "ProvisionedDevices" in profile:
            raise ValueError(f"The App Store profile in {bundle_id} must not list registered devices")
        return set()

    devices = profile.get("ProvisionedDevices")
    if not isinstance(devices, list) or not devices or not all(isinstance(device, str) and device for device in devices):
        raise ValueError(f"The profile for {bundle_id} must include registered devices")
    return {device.upper() for device in devices}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("ipa", type=Path)
    parser.add_argument("--team", required=True, help="Apple Developer team ID")
    parser.add_argument("--app-profile", required=True, help="Installed provisioning profile name or UUID")
    parser.add_argument("--share-profile", required=True, help="Installed share target profile name or UUID")
    parser.add_argument("--method", choices=("app-store-connect", "release-testing"), default="app-store-connect")
    parser.add_argument("--device-udid", action="append", default=[],
                        help="Require this device in both release-testing profiles. May be repeated.")
    args = parser.parse_args()
    if not args.archive.is_dir() or args.archive.suffix != ".xcarchive":
        parser.error("Choose an Xcode archive")
    if not re.fullmatch(r"[A-Z0-9]{10}", args.team):
        parser.error("Enter a 10-character Apple Developer team ID")
    if args.ipa.suffix != ".ipa" or args.ipa.exists() or args.ipa.is_symlink():
        parser.error("Choose a new .ipa output path")
    if args.device_udid and args.method != "release-testing":
        parser.error("--device-udid requires --method release-testing")
    requested_devices = {udid.strip().upper() for udid in args.device_udid}
    if "" in requested_devices:
        parser.error("Enter hardware UDIDs from Xcode's device list")

    try:
        with TemporaryDirectory(prefix=".second-brain-export-", dir=args.ipa.parent) as directory:
            work = Path(directory).resolve()
            options = work / "ExportOptions.plist"
            options.write_bytes(plistlib.dumps({
                "method": args.method,
                "destination": "export",
                "teamID": args.team,
                "signingStyle": "manual",
                "signingCertificate": "Apple Distribution",
                "provisioningProfiles": {APP: args.app_profile, SHARE: args.share_profile},
                "manageAppVersionAndBuildNumber": False,
            }))
            export = work / "export"
            subprocess.run(("xcodebuild", "-exportArchive", "-archivePath", args.archive.resolve(),
                            "-exportPath", export, "-exportOptionsPlist", options), check=True)
            ipas = list(export.glob("*.ipa"))
            if len(ipas) != 1:
                raise ValueError("Xcode should export one IPA")
            unpacked = work / "unpacked"
            command("ditto", "-x", "-k", ipas[0], unpacked)
            bundles = list((unpacked / "Payload").glob("*.app"))
            if len(bundles) != 1:
                raise ValueError("The IPA should contain one app")
            app = bundles[0]
            command("codesign", "--verify", "--deep", "--strict", app)
            share_bundle = app / "PlugIns" / "SecondBrainShare.appex"
            info, app_id = verify_app(app, APP, args.team)
            share, share_id = verify_app(share_bundle, SHARE, args.team)
            verify_distribution_targets(info, share)
            verify_device_binary(app, info)
            verify_device_binary(share_bundle, share)
            app_devices = verify_profile(app, APP, args.team, app_id, args.method)
            share_devices = verify_profile(share_bundle, SHARE, args.team, share_id, args.method)
            if args.method == "release-testing":
                for bundle_id, devices in ((APP, app_devices), (SHARE, share_devices)):
                    if not requested_devices <= devices:
                        raise ValueError(f"The profile for {bundle_id} is missing a requested test device")
                if not app_devices & share_devices:
                    raise ValueError("The app and share extension profiles have no registered device in common")
            else:
                verify_privacy_policy_link(info)
            for key in ("CFBundleVersion", "CFBundleShortVersionString"):
                if not info.get(key) or share.get(key) != info[key]:
                    raise ValueError(f"The app and share extension must have the same {key}")
            verify_resources(app, share_bundle)
            os.link(ipas[0], args.ipa)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"iOS export failed: {error}\n")
    print(f"Verified signed IPA at {args.ipa}")


if __name__ == "__main__":
    main()
