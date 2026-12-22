"""Check that build-site.sh refuses overlapping paths, including through symlinks."""

from pathlib import Path
import shutil
import subprocess
import tempfile


release = Path(__file__).resolve().parent
script_source = release / 'build-site.sh'

with tempfile.TemporaryDirectory(prefix='second-brain-site-test-') as directory:
    temporary = Path(directory)
    real_repo = temporary / 'real-repo'
    (real_repo / 'scripts/release').mkdir(parents=True)
    (real_repo / 'docs/site').mkdir(parents=True)
    (real_repo / 'docs/privacy').mkdir(parents=True)
    shutil.copy2(script_source, real_repo / 'scripts/release/build-site.sh')
    (real_repo / 'docs/site/index.html').write_text('<h1>Site</h1>\n')
    (real_repo / 'docs/privacy/privacy.html').write_text('<h1>Privacy</h1>\n')

    linked_repo = temporary / 'linked-repo'
    linked_repo.symlink_to(real_repo)
    linked_script = linked_repo / 'scripts/release/build-site.sh'

    # Unsafe targets accessed through the symlinked checkout or physical path must be rejected without deleting sources.
    for unsafe in (
        linked_repo,
        real_repo,
        temporary,
        linked_repo / 'docs/site',
        real_repo / 'docs/site',
        linked_repo / 'docs/site/nested',
        linked_repo / 'docs/privacy',
        real_repo / 'docs/privacy',
        linked_repo / 'docs/privacy/nested',
    ):
        result = subprocess.run([str(linked_script), str(unsafe)], capture_output=True, text=True, timeout=30)
        assert result.returncode != 0, f'Expected rejection for {unsafe}, got stdout={result.stdout!r}'
        assert (real_repo / 'docs/site/index.html').read_text() == '<h1>Site</h1>\n'
        assert (real_repo / 'docs/privacy/privacy.html').read_text() == '<h1>Privacy</h1>\n'

    # A separate output directory succeeds even when invoked via the symlinked checkout.
    output = temporary / 'site-out'
    subprocess.run([str(linked_script), str(output)], check=True, capture_output=True, text=True, timeout=30)
    assert (output / 'index.html').read_text() == '<h1>Site</h1>\n'
    assert (output / 'privacy.html').read_text() == '<h1>Privacy</h1>\n'
    assert (output / '.nojekyll').exists()
    print('Verified build-site.sh path guards (including symlinked checkouts) and output assembly.')
