"""Check that invalid extension packages leave the previous release intact."""

import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile


release = Path(__file__).resolve().parent
source = Path(sys.argv[1]) if len(sys.argv) > 1 else release.parents[1] / 'extension/.output/chrome-mv3'

with tempfile.TemporaryDirectory(prefix='second-brain-package-test-') as directory:
    temporary = Path(directory)
    extension = temporary / 'extension'
    output = temporary / 'release'
    shutil.copytree(source, extension, symlinks=True)
    command = ['node', release / 'package.mjs', 'extension', '--extension-dir', extension, '--out', output]

    def package(**options):
        return subprocess.run(command, capture_output=True, text=True, timeout=30, **options)

    manifest_path = extension / 'manifest.json'
    manifest = json.loads(manifest_path.read_text())
    archive = Path(package(check=True).stdout.strip())
    original_zip = archive.read_bytes()
    checksum = archive.with_suffix('.zip.sha256')
    original_checksum = checksum.read_text()
    assert original_checksum == f'{hashlib.sha256(original_zip).hexdigest()}  {archive.name}\n'
    policy = (release.parents[1] / 'docs/privacy/privacy.html').read_bytes()
    with zipfile.ZipFile(archive) as package_zip:
        assert package_zip.read('privacy.html') == policy

    relaxed_policy = manifest['content_security_policy']['extension_pages'].replace(
        "connect-src 'self'", "connect-src 'self' https:"
    )
    for change in (
        {'host_permissions': ['<all_urls>']},
        {'permissions': [*manifest['permissions'], 'tabs']},
        {'content_security_policy': {'extension_pages': relaxed_policy}},
    ):
        manifest_path.write_text(json.dumps({**manifest, **change}))
        failure = package()
        assert failure.returncode and 'unexpected' in failure.stderr, failure.stderr
    manifest_path.write_text(json.dumps(manifest))

    privacy_path = extension / 'privacy.html'
    privacy_path.write_bytes(policy + b'\n<!-- stale build -->\n')
    failure = package()
    assert failure.returncode and 'privacy notice differs' in failure.stderr, failure.stderr
    assert archive.read_bytes() == original_zip
    assert checksum.read_text() == original_checksum
    privacy_path.write_bytes(policy)

    link = extension / 'unrelated-file'
    link.symlink_to(archive)
    failure = package()
    assert failure.returncode and 'symbolic links' in failure.stderr, failure.stderr
    link.unlink()

    tools = temporary / 'failing-tools'
    tools.mkdir()
    zip_stub = tools / 'zip'
    zip_stub.write_text('#!/bin/sh\nprintf partial > "$2"\nexit 3\n')
    zip_stub.chmod(0o700)
    failure = package(env={**os.environ, 'PATH': str(tools) + os.pathsep + os.environ['PATH']})
    assert failure.returncode, failure.stdout
    assert archive.read_bytes() == original_zip
    assert checksum.read_text() == original_checksum
    assert set(output.iterdir()) == {archive, checksum}
    print('Verified extension checksums, permissions, content policy, privacy notice, and archive recovery.')
