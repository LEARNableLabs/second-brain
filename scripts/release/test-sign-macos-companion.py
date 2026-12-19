"""Exercise disk-image packaging with simulated macOS commands."""

import importlib.util
from pathlib import Path
import plistlib
import shutil
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location(
    "sign_macos_companion", Path(__file__).with_name("sign-macos-companion.py")
)
signer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(signer)
IDENTITY = "Developer ID Application: Example (TEAMID1234)"
check_output = subprocess.check_output


class DiskImageTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.work = Path(temporary.name).resolve()
        self.source = self.work / "archive"
        self.output = self.work / "SecondBrain.dmg"
        self.events = []
        self.fail_installer = False
        self.fail_detach = False
        self.payload = None
        self.mount = None
        self.architectures = {"node": "arm64", "better_sqlite3.node": "arm64"}
        self.build_versions = {}

        for relative, kind in (("runtime/node", 2), ("node_modules/sqlite/better_sqlite3.node", 8)):
            binary = self.source / relative
            binary.parent.mkdir(parents=True)
            binary.write_bytes(struct.pack("<IiiIIIII", 0xfeedfacf, 0x0100000c, 0, kind, 0, 0, 0, 0))
        (self.source / "install.sh").write_text("#!/bin/sh\n", encoding="utf-8")
        (self.source / "runtime-link").symlink_to("runtime/node")

    def simulate(self, *args):
        executable, action = args[:2]
        self.events.append((executable, action))
        self.assertFalse(self.output.exists(), "An image became available before validation finished")
        if executable == "codesign" and "--entitlements" in args:
            entitlements = args[args.index("--entitlements") + 1]
            self.assertEqual(plistlib.loads(entitlements.read_bytes()), {"com.apple.security.cs.allow-jit": True})
            self.assertEqual(args[-1].name, "node")
        if (executable, action) == ("hdiutil", "create"):
            self.payload = args[args.index("-srcfolder") + 1]
            instructions = (self.payload / "Install Second Brain.txt").read_text(encoding="utf-8")
            self.assertIn("macOS 13.5 or later", instructions)
            args[-1].write_bytes(b"simulated disk image")
        if (executable, action) == ("hdiutil", "attach"):
            self.assertIn("-readonly", args)
            self.assertIn("-nobrowse", args)
            self.mount = args[args.index("-mountpoint") + 1]
            self.assertIn(("hdiutil", "verify"), self.events)
            shutil.copytree(self.payload, self.mount, symlinks=True, dirs_exist_ok=True)
        if executable == sys.executable:
            self.assertEqual(action.name, "test-install.py")
            self.assertIsNotNone(self.mount, "The installer was exercised before mounting the image")
            self.assertEqual(args[-1], self.mount / "second-brain-companion")
            self.assertEqual((args[-1] / "runtime-link").resolve(), args[-1] / "runtime/node")
            if self.fail_installer:
                raise subprocess.CalledProcessError(1, args)
        if (executable, action) == ("hdiutil", "detach"):
            self.assertEqual(args[-1], self.mount)
            if self.fail_detach:
                raise subprocess.CalledProcessError(1, args)
            shutil.rmtree(self.mount)

    def build(self):
        with patch.object(signer, "run", self.simulate), patch.object(signer.subprocess, "check_output", self.inspect):
            signer.build_image(self.source, self.output, IDENTITY)

    def inspect(self, args, **options):
        if args[:2] == ("lipo", "-archs"):
            return self.architectures[args[-1].name]
        if args[:3] == ("xcrun", "vtool", "-arch"):
            binary, architecture = args[-1].name, args[3]
            self.assertIn(architecture, self.architectures[binary].split())
            return self.build_versions.get((binary, architecture), "cmd LC_BUILD_VERSION\n    platform MACOS\n")
        return check_output(args, **options)

    def test_rejects_mismatched_sqlite_before_signing(self):
        self.architectures["better_sqlite3.node"] = "x86_64"
        with self.assertRaisesRegex(ValueError, r"better_sqlite3\.node is missing Node's arm64"):
            self.build()
        self.assertEqual(self.events, [])
        self.assertFalse(self.output.exists())

    def test_all_runtime_architectures_must_be_present(self):
        self.architectures["node"] = "x86_64 arm64"
        with self.assertRaisesRegex(ValueError, "missing Node's x86_64"):
            self.build()
        self.architectures["better_sqlite3.node"] = "arm64 x86_64"
        self.build()
        self.assertTrue(self.output.exists())

    def test_rejects_a_simulator_slice_even_when_the_architecture_matches(self):
        self.architectures = {"node": "arm64 x86_64", "better_sqlite3.node": "arm64 x86_64"}
        self.build_versions[("better_sqlite3.node", "x86_64")] = "cmd LC_BUILD_VERSION\n    platform IOSSIMULATOR\n"
        with self.assertRaisesRegex(ValueError, "does not target macOS on x86_64"):
            self.build()
        self.assertEqual(self.events, [])
        self.assertFalse(self.output.exists())

    def test_accepts_older_macos_load_commands_and_rejects_missing_platform(self):
        for binary in self.architectures:
            self.build_versions[(binary, "arm64")] = "cmd LC_VERSION_MIN_MACOSX\n    version 11.0\n"
        with patch.object(signer.subprocess, "check_output", self.inspect):
            self.assertEqual(len(signer.verify_binaries(self.source, "arm64")), 2)
        self.build_versions[("node", "arm64")] = "Load command 0\n"
        with self.assertRaisesRegex(ValueError, "runtime/node does not target macOS on arm64"):
            self.build()
        self.assertEqual(self.events, [])
        self.assertFalse(self.output.exists())

    def test_architecture_must_include_the_packaging_runner(self):
        with patch.object(signer.subprocess, "check_output", self.inspect):
            with self.assertRaisesRegex(ValueError, "Node runtime is missing the x86_64 architecture"):
                signer.verify_binaries(self.source, "x86_64")
            self.assertEqual(len(signer.verify_binaries(self.source, "arm64")), 2)

    def test_runs_the_installer_from_the_read_only_mount(self):
        self.build()
        self.assertEqual(self.events[-1], ("hdiutil", "detach"))
        self.assertEqual(self.output.read_bytes(), b"simulated disk image")
        self.assertTrue((self.source / "runtime-link").is_symlink())
        self.assertFalse(list(self.work.glob(".second-brain-dmg-*")))

    def test_failed_mounted_install_detaches_and_leaves_no_output(self):
        self.fail_installer = True
        with self.assertRaises(subprocess.CalledProcessError):
            self.build()
        self.assertEqual(self.events[-1], ("hdiutil", "detach"))
        self.assertFalse(self.output.exists())

    def test_detach_failure_leaves_no_output(self):
        self.fail_detach = True
        with self.assertRaises(subprocess.CalledProcessError):
            self.build()
        self.assertEqual(self.events[-1], ("hdiutil", "detach"))
        self.assertFalse(self.output.exists())


if __name__ == "__main__":
    unittest.main()
