"""Vendor the pinned browser Python runtime and the curated package dependency closure.

Run before building the assistant image. This downloads files; it never executes Python
on behalf of readers. Wheels are checked against the upstream lockfile hashes.
"""
import concurrent.futures
import hashlib
import json
from pathlib import Path
import urllib.request

VERSION = '314.0.7'
ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / 'app/vendor/pyodide' / VERSION
BASE = f'https://cdn.jsdelivr.net/pyodide/v{VERSION}/full/'
PACKAGES = ['numpy', 'scipy', 'sympy', 'pandas', 'matplotlib', 'networkx', 'scikit-learn', 'jedi']
CORE = ['pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json']


def fetch(name, expected=None):
    path = DEST / name
    if path.exists() and expected and hashlib.sha256(path.read_bytes()).hexdigest() == expected:
        return name, expected
    with urllib.request.urlopen(BASE + name, timeout=120) as response:
        data = response.read()
    actual = hashlib.sha256(data).hexdigest()
    if expected and actual != expected:
        raise RuntimeError('SHA256 mismatch: ' + name)
    path.write_bytes(data)
    print(f'{name}: {len(data):,} bytes', flush=True)
    return name, actual


def main():
    DEST.mkdir(parents=True, exist_ok=True)
    manifest_path = DEST / 'manifest.json'
    previous = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
    fetch('pyodide-lock.json', previous.get('files', {}).get('pyodide-lock.json'))
    lock = json.loads((DEST / 'pyodide-lock.json').read_text())
    selected = set()
    def include(name):
        if name in selected:
            return
        selected.add(name)
        for dependency in lock['packages'][name]['depends']:
            include(dependency)
    for name in PACKAGES:
        include(name)
    files = {name: previous.get('files', {}).get(name) for name in CORE}
    for name in selected:
        package = lock['packages'][name]
        files[package['file_name']] = package['sha256']
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        fetched = dict(pool.map(lambda item: fetch(*item), files.items()))
    manifest = {'version': VERSION, 'source': BASE, 'packages': PACKAGES,
                'files': dict(sorted(fetched.items()))}
    manifest_path.write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
    print(f'Ready: {len(fetched)} files, {sum((DEST/n).stat().st_size for n in fetched)/1048576:.1f} MiB')


if __name__ == '__main__':
    main()
