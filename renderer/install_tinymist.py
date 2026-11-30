"""Install a checksum-pinned upstream Tinymist binary (build time only)."""
import hashlib
import io
from pathlib import Path
import platform
import sys
import tarfile
from urllib.request import urlopen

RELEASE = '0.15.0'
PLATFORMS = {
    'x86_64': '8e46c23b4d3047f1e9d607568057453e4f6ecfe85e95a77355c159ca3b768544',
    'aarch64': 'eaf166290b8c8ae9000b5a36f5317612e754c499af2e15c228622a9118ccad08',
}
if __name__ == '__main__':
    arch = platform.machine()
    checksum = PLATFORMS[arch]
    url = f'https://github.com/Myriad-Dreamin/tinymist/releases/download/v{RELEASE}/tinymist-{arch}-unknown-linux-gnu.tar.gz'
    data = Path(sys.argv[1]).read_bytes() if len(sys.argv) > 1 else urlopen(url, timeout=120).read(80*1024*1024)
    if hashlib.sha256(data).hexdigest() != checksum:
        raise RuntimeError('Tinymist archive checksum mismatch.')
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as archive:
        binary = next(m for m in archive if Path(m.name).name == 'tinymist' and m.isfile())
        target = Path('/usr/local/bin/tinymist')
        target.write_bytes(archive.extractfile(binary).read())
        target.chmod(0o755)
        license_target = Path('/usr/share/doc/tinymist/LICENSE')
        license_target.parent.mkdir(parents=True, exist_ok=True)
        license_target.write_bytes(Path(__file__).with_name('tinymist-LICENSE.txt').read_bytes())
        for item in archive.getmembers():
            if item.isfile() and Path(item.name).name.upper().startswith(('LICENSE', 'COPYING')):
                target = Path('/usr/share/doc/tinymist') / Path(item.name).name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(archive.extractfile(item).read())
