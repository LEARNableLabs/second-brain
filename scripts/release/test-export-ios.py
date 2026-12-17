"""Exercise the local iOS exporter with simulated Apple command output."""

from contextlib import redirect_stderr, redirect_stdout
from datetime import datetime
import importlib.util
import io
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location("export_ios", Path(__file__).with_name("export-ios.py"))
exporter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(exporter)
TEAM = "TESTTEAM01"
DEVICE = "00008030-001544522E60802E"


class ExportTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.work = Path(temporary.name)
        self.archive = self.work / "SecondBrain.xcarchive"
        self.archive.mkdir()
        self.output = self.work / "SecondBrain.ipa"
        self.unpacked = self.work / "fixture"
        self.app = self.unpacked / "Payload" / "SecondBrain.app"
        self.share = self.app / "PlugIns" / "SecondBrainShare.appex"
        self.entitlements = {}
        self.binary_builds = {}
        for bundle, identifier in ((self.app, exporter.APP), (self.share, exporter.SHARE)):
            bundle.mkdir(parents=True)
            info = {
                "CFBundleIdentifier": identifier,
                "CFBundleExecutable": bundle.stem,
                "CFBundleVersion": "1",
                "CFBundleShortVersionString": "0.1.0",
                "SecondBrainPrivacyPolicyURL": "https://example.org/privacy",
                "CFBundleSupportedPlatforms": ["iPhoneOS"],
            }
            if bundle == self.app:
                info["UIDeviceFamily"] = [1, 2]
            else:
                supported = " OR ".join(
                    f'ANY $attachment.registeredTypeIdentifiers UTI-CONFORMS-TO "{content_type}"'
                    for content_type in ("public.url", "public.text", "public.json", "public.mpeg-4")
                )
                info["NSExtension"] = {
                    "NSExtensionPointIdentifier": "com.apple.share-services",
                    "NSExtensionPrincipalClass": "SecondBrainShare.ShareViewController",
                    "NSExtensionAttributes": {
                        "NSExtensionActivationRule": "SUBQUERY(extensionItems, $item, "
                        "$item.attributedContentText != nil OR SUBQUERY($item.attachments, $attachment, "
                        f"{supported}).@count > 0).@count > 0",
                    },
                }
            (bundle / "Info.plist").write_bytes(plistlib.dumps(info))
            (bundle / bundle.stem).write_bytes(b"release executable fixture")
            self.binary_builds[bundle.stem] = (b"      platform IOS\n", b"arm64\n")
            self.entitlements[bundle.name] = {
                "application-identifier": f"{TEAM}.{identifier}",
                "com.apple.developer.team-identifier": TEAM,
                "com.apple.security.application-groups": [exporter.APP_GROUP],
                "get-task-allow": False,
            }
            self.write_profile(bundle)
            shutil.copyfile(exporter.REPOSITORY / "mobile/ios/PrivacyInfo.xcprivacy", bundle / "PrivacyInfo.xcprivacy")
        for relative in (
            "docs/privacy/privacy.html", "shared/src/demo/sample-replay.json",
            "shared/src/demo/sample-storyboard.json", "mobile/demo/res/raw/sample_replay_video.mp4",
        ):
            resource = exporter.REPOSITORY / relative
            shutil.copyfile(resource, self.app / resource.name)

    def write_profile(self, bundle, **overrides):
        profile = {
            "TeamIdentifier": [TEAM],
            "ExpirationDate": datetime(2099, 1, 1),
            "Entitlements": self.entitlements[bundle.name],
        } | overrides
        (bundle / "embedded.mobileprovision").write_bytes(plistlib.dumps(profile))

    def apple(self, args, **_):
        result = b""
        if args[0] == "xcodebuild":
            directory = args[args.index("-exportPath") + 1]
            directory.mkdir()
            (directory / "SecondBrain.ipa").write_bytes(b"exported package fixture")
        elif args[0] == "ditto":
            shutil.copytree(self.unpacked, args[-1])
        elif args[0] == "codesign" and args[1] == "-d":
            result = plistlib.dumps(self.entitlements[args[-1].name])
        elif args[0] == "security":
            result = args[-1].read_bytes()
        elif args[:3] == ("xcrun", "vtool", "-show-build"):
            result = self.binary_builds[args[-1].name][0]
        elif args[:3] == ("xcrun", "lipo", "-archs"):
            result = self.binary_builds[args[-1].name][1]
        elif tuple(args[:4]) != ("codesign", "--verify", "--deep", "--strict"):
            self.fail(f"Unexpected command {args!r}")
        return subprocess.CompletedProcess(args, 0, result)

    def export(self, *options, failure=None):
        args = [
            "export-ios.py", str(self.archive), str(self.output),
            "--team", TEAM, "--app-profile", "App profile", "--share-profile", "Share profile", *options,
        ]
        with patch.object(sys, "argv", args), patch.object(exporter.subprocess, "run", self.apple):
            with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()) as stderr:
                if failure is None:
                    exporter.main()
                    self.assertEqual(self.output.read_bytes(), b"exported package fixture")
                    return
                with self.assertRaises(SystemExit) as raised:
                    exporter.main()
                self.assertEqual(raised.exception.code, 1)
                self.assertIn(failure, stderr.getvalue())
                self.assertFalse(self.output.exists())

    def test_app_store_accepts_both_distribution_profiles(self):
        self.export()

    def test_app_store_rejects_invalid_app_or_share_profiles(self):
        for bundle in (self.app, self.share):
            for overrides, expected in (
                ({"ProvisionedDevices": [DEVICE]}, "App Store"),
                ({"ProvisionsAllDevices": True}, "all devices"),
                ({"ExpirationDate": datetime(2000, 1, 1)}, "expired"),
                ({"TeamIdentifier": ["OTHERTEAM1"]}, "App ID and App Group"),
                ({"Entitlements": self.entitlements[bundle.name] | {"application-identifier": f"{TEAM}.com.example.other"}},
                 "App ID and App Group"),
                ({"Entitlements": self.entitlements[bundle.name] | {"com.apple.security.application-groups": []}},
                 "App ID and App Group"),
                ({"Entitlements": self.entitlements[bundle.name] | {"get-task-allow": True}}, "debugging"),
            ):
                with self.subTest(bundle=bundle.name, profile=overrides.keys()):
                    self.write_profile(bundle, **overrides)
                    try:
                        self.export(failure=expected)
                    finally:
                        self.output.unlink(missing_ok=True)
                        self.write_profile(bundle)

    def test_app_store_requires_the_share_profile(self):
        (self.share / "embedded.mobileprovision").unlink()
        self.export(failure="Missing the provisioning profile")

    def test_export_rejects_simulator_targets_and_iphone_only_apps(self):
        for bundle, overrides, expected in (
            (self.app, {"CFBundleSupportedPlatforms": ["iPhoneSimulator"]}, "must be built for iOS devices"),
            (self.share, {"CFBundleSupportedPlatforms": ["iPhoneSimulator"]}, "must be built for iOS devices"),
            (self.app, {"UIDeviceFamily": [1]}, "must support both iPhone and iPad"),
        ):
            with self.subTest(bundle=bundle.name, overrides=overrides):
                plist = bundle / "Info.plist"
                original = plist.read_bytes()
                plist.write_bytes(plistlib.dumps(plistlib.loads(original) | overrides))
                try:
                    self.export(failure=expected)
                finally:
                    plist.write_bytes(original)

    def test_export_rejects_incomplete_share_extension_metadata(self):
        plist = self.share / "Info.plist"
        info = plistlib.loads(plist.read_bytes())
        extension = info["NSExtension"]
        activation = extension["NSExtensionAttributes"]["NSExtensionActivationRule"]
        for overrides, expected in (
            ({"NSExtensionPointIdentifier": "com.apple.widgetkit-extension"}, "share-services extension point"),
            ({"NSExtensionPrincipalClass": "$(PRODUCT_MODULE_NAME).ShareViewController"}, "compiled ShareViewController"),
            ({"NSExtensionAttributes": {"NSExtensionActivationRule": True}}, "activation rules"),
            ({"NSExtensionAttributes": {"NSExtensionActivationRule":
                activation.replace('UTI-CONFORMS-TO "public.mpeg-4"', 'UTI-CONFORMS-TO "public.data"')}},
             "activation rules"),
        ):
            with self.subTest(overrides=overrides):
                plist.write_bytes(plistlib.dumps(info | {"NSExtension": extension | overrides}))
                self.export(failure=expected)

    def test_export_checks_the_actual_binaries_in_both_targets(self):
        for bundle in (self.app, self.share):
            binary = bundle / bundle.stem
            original = binary.read_bytes()
            for build, architecture in ((b"platform IOSSIMULATOR\n", b"arm64\n"),
                                        (b"platform IOS\nplatform IOSSIMULATOR\n", b"arm64 x86_64\n"),
                                        (b"platform IOS\n", b"x86_64\n")):
                with self.subTest(bundle=bundle.name, build=build, architecture=architecture):
                    self.binary_builds[bundle.stem] = (build, architecture)
                    self.export(failure="must target arm64 iOS devices")
            self.binary_builds[bundle.stem] = (b"platform IOS\n", b"arm64\n")
            binary.write_bytes(b"Debug build: SECOND_BRAIN_UI_TEST_LIBRARY")
            self.export(failure="includes the UI test library override")
            binary.write_bytes(original)

    def test_export_requires_the_packaged_share_executable(self):
        (self.share / self.share.stem).unlink()
        self.export(failure="Missing a packaged executable in SecondBrainShare.appex")

    def test_release_testing_matches_device_in_both_profiles(self):
        self.write_profile(self.app, ProvisionedDevices=[DEVICE])
        self.write_profile(self.share, ProvisionedDevices=[DEVICE.lower()])
        self.export("--method", "release-testing", "--device-udid", DEVICE.lower())

    def test_release_testing_rejects_a_device_missing_from_share_profile(self):
        self.write_profile(self.app, ProvisionedDevices=[DEVICE])
        self.write_profile(self.share, ProvisionedDevices=["00008030-001544522E60802F"])
        self.export("--method", "release-testing", "--device-udid", DEVICE, failure="missing a requested test device")

    def test_release_testing_rejects_profiles_with_no_shared_device(self):
        self.write_profile(self.app, ProvisionedDevices=[DEVICE])
        self.write_profile(self.share, ProvisionedDevices=["00008030-001544522E60802F"])
        self.export("--method", "release-testing", failure="no registered device in common")


if __name__ == "__main__":
    unittest.main()
