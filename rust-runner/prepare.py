"""Build and record the read-only dependency artifacts once, when building the image."""
import json
from pathlib import Path
import subprocess
import tomllib

root = Path('/opt/rust-libs')
(root / 'main.rs').write_text('fn main() {}\n')
args = ['cargo', 'build', '--message-format=json', '-j', '4']
if (root / 'Cargo.lock').exists():
    args += ['--locked']
result = subprocess.run(args, cwd=root, stdout=subprocess.PIPE, text=True, check=True)
subprocess.run(['cargo', 'fetch', '--locked'], cwd=root, check=True)
metadata = json.loads(subprocess.check_output(['cargo', 'metadata', '--locked', '--offline', '--format-version=1'], cwd=root))
names = tomllib.loads((root / 'Cargo.toml').read_text())['dependencies']
externs = {}
versions = {p['name']: p['version'] for p in metadata['packages'] if p['name'] in names}
for line in result.stdout.splitlines():
    event = json.loads(line)
    if event.get('reason') != 'compiler-artifact':
        continue
    name = event['target']['name']
    if name.replace('_', '-') not in names and name not in names:
        continue
    for file in event['filenames']:
        if file.endswith('.rlib'):
            externs[name] = file
assert len(externs) == len(names), (externs, names)
sysroot = subprocess.check_output(['rustc', '--print', 'sysroot'], text=True).strip()
environment = {
    'rust': subprocess.check_output(['rustc', '--version'], text=True).split()[1],
    'libraries': ['std'] + [f'{name} {versions[name]}' for name in names],
    'sysroot': sysroot,
    'rustc': sysroot + '/bin/rustc',
    'analyzer': sysroot + '/bin/rust-analyzer',
    'externs': externs,
}
Path('/runner/environment.json').write_text(json.dumps(environment, indent=2))
# Evcxr uses the same explicitly versioned dependencies and feature flags as
# the single-file laboratory. No :dep setup or online crate lookup per cell.
config = root / 'evcxr'
config.mkdir(exist_ok=True)
lines = ['[evcxr]', 'offline_mode = true', '', '[dependencies]']
for name, spec in names.items():
    options = dict(spec) if isinstance(spec, dict) else {}
    options['version'] = '=' + versions[name]
    fields = ', '.join(key + ' = ' + json.dumps(value) for key, value in options.items())
    lines.append(name + ' = { ' + fields + ' }')
(config / 'evcxr.toml').write_text('\n'.join(lines) + '\n')
print(json.dumps({k: environment[k] for k in ('rust', 'libraries')}))
