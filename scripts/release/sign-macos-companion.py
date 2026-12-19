"""Create a verified Developer ID–signed disk image from a macOS companion archive."""

import argparse
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory


MACH_O = {
    bytes.fromhex(magic) for magic in (
        "feedface", "cefaedfe", "feedfacf", "cffaedfe",
        "cafebabe", "bebafeca", "cafebabf", "bfbafeca",
    )
}


def run(*args):
    subprocess.run(args, check=True)


def mach_objects(bundle):
    for file in bundle.rglob("*"):
        if file.is_symlink():
            if not file.resolve().is_relative_to(bundle):
                raise ValueError(f"Companion contains a link outside the archive at {file.relative_to(bundle)}")
            continue
        if not file.is_file():
            continue
        with file.open("rb") as content:
            if content.read(4) not in MACH_O:
                continue
        # Java class files share the fat Mach-O magic. Confirm the type before signing.
        kind = subprocess.check_output(("file", "-b", file), text=True)
        if kind.startswith("Mach-O"):
            yield file


def targets_macos(binary, architecture):
    output = subprocess.check_output(("xcrun", "vtool", "-arch", architecture, "-show-build", binary), text=True)
    fields = [line.split() for line in output.splitlines()]
    modern = {row[1].upper() for row in fields if len(row) == 2 and row[0] == "platform"}
    legacy = {row[1] for row in fields if len(row) == 2 and row[0] == "cmd" and row[1].startswith("LC_VERSION_MIN_")}
    return bool(modern or legacy) and modern <= {"MACOS"} and legacy <= {"LC_VERSION_MIN_MACOSX"}


def verify_binaries(bundle, expected_arch=None):
    node = bundle / "runtime/node"
    binaries = list(mach_objects(bundle))
    if node not in binaries or not any(file.name == "better_sqlite3.node" for file in binaries):
        raise ValueError("Choose an extracted macOS companion archive with its bundled Node and SQLite binaries.")

    def architectures(file):
        return set(subprocess.check_output(("lipo", "-archs", file), text=True).split())

    node_archs = architectures(node)
    if not node_archs or not node_archs <= {"arm64", "x86_64"}:
        raise ValueError("The bundled Node runtime must support Apple silicon or Intel Macs.")
    if expected_arch is not None and expected_arch not in node_archs:
        raise ValueError(f"The bundled Node runtime is missing the {expected_arch} architecture.")

    for binary in binaries:
        binary_archs = node_archs if binary == node else architectures(binary)
        missing = node_archs - binary_archs
        if missing:
            raise ValueError(f"{binary.relative_to(bundle)} is missing Node's {', '.join(sorted(missing))} architecture.")
        for architecture in sorted(binary_archs):
            if not targets_macos(binary, architecture):
                raise ValueError(f"{binary.relative_to(bundle)} does not target macOS on {architecture}.")
    return binaries


def build_image(source, output, identity):
    with TemporaryDirectory(prefix=".second-brain-dmg-", dir=output.parent) as directory:
        work = Path(directory).resolve()
        payload = work / "payload"
        bundle = payload / "second-brain-companion"
        shutil.copytree(source, bundle, symlinks=True)
        node = bundle / "runtime/node"
        binaries = verify_binaries(bundle)

        entitlements = work / "node.plist"
        entitlements.write_bytes(plistlib.dumps({"com.apple.security.cs.allow-jit": True}))
        for binary in binaries:
            options = ("--entitlements", entitlements) if binary == node else ()
            run("codesign", "--force", "--sign", identity, "--timestamp", "--options", "runtime", *options, binary)
            run("codesign", "--verify", "--strict", binary)

        (payload / "Install Second Brain.txt").write_text(
            "Install the Second Brain companion\n\n"
            "The bundled Node runtime requires macOS 13.5 or later.\n\n"
            "Open Terminal. Drag install.sh from the second-brain-companion folder on this disk image "
            "into the Terminal window, then press Return.\n\n"
            "If the installer asks for an extension ID, add --extension-id followed by the ID "
            "shown for Second Brain on your browser’s extensions page.\n"
            "Open the Second Brain popup and choose Sync now.\n",
            encoding="utf-8",
        )
        staged = work / "SecondBrain.dmg"
        run("hdiutil", "create", "-fs", "HFS+", "-format", "UDZO", "-volname", "Second Brain",
            "-srcfolder", payload, staged)
        run("codesign", "--sign", identity, "--timestamp", staged)
        run("codesign", "--verify", "--strict", staged)
        run("hdiutil", "verify", staged)

        mount = work / "mounted"
        mount.mkdir()
        run("hdiutil", "attach", "-readonly", "-nobrowse", "-mountpoint", mount, staged)
        try:
            smoke_test = Path(__file__).with_name("test-install.py")
            run(sys.executable, smoke_test, mount / bundle.name)
        finally:
            run("hdiutil", "detach", mount)
        os.link(staged, output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("companion", type=Path, help="Extracted second-brain-companion directory")
    parser.add_argument("dmg", type=Path, help="New disk image path")
    parser.add_argument("--identity", required=True, help="Developer ID Application identity in the local Keychain")
    args = parser.parse_args()
    if sys.platform != "darwin":
        parser.error("Run this command on macOS")
    if not args.identity.startswith("Developer ID Application:"):
        parser.error("Choose a Developer ID Application signing identity")
    if not (args.companion / "install.sh").is_file():
        parser.error("Choose an extracted macOS companion archive")
    if args.dmg.suffix != ".dmg" or args.dmg.exists() or args.dmg.is_symlink():
        parser.error("Choose a new .dmg output path")
    try:
        # Keep the output outside the source tree to avoid copying the staging directory into itself.
        if args.dmg.resolve().is_relative_to(args.companion.resolve()):
            raise ValueError("Choose a disk image outside the extracted companion directory.")
        build_image(args.companion.resolve(), args.dmg.absolute(), args.identity)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"macOS disk image failed: {error}\n")
    print(f"Verified signed disk image at {args.dmg}")


if __name__ == "__main__":
    main()
