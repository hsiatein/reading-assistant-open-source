"""Add notebook routes to the independently buildable existing workers."""
from pathlib import Path
import json
import sys

language = sys.argv[1]
service = Path('/runner/service.py')
text = service.read_text()
marker = "if __name__ == '__main__':"
assert text.count(marker) == 1
service.write_text(text.replace(marker, f"from notebook_api import install_notebooks\ninstall_notebooks(app, {language!r})\n\n" + marker))
if language == 'rust':
    # The controller runs as root, so Jupyter prefers its user spec over the
    # system spec even though kernels themselves run under isolated users.
    for spec in (Path('/usr/local/share/jupyter/kernels/rust/kernel.json'),
                 Path.home() / '.local/share/jupyter/kernels/rust/kernel.json'):
        data = json.loads(spec.read_text())
        data.setdefault('env', {})['EVCXR_CONFIG_DIR'] = '/opt/rust-libs/evcxr'
        spec.write_text(json.dumps(data))
if language == 'julia':
    folder = Path('/usr/local/share/jupyter/kernels/reader-julia')
    folder.mkdir(parents=True, exist_ok=True)
    (folder / 'kernel.json').write_text(json.dumps({
        'argv': ['/usr/local/julia/bin/julia', '--startup-file=no', '--project=/opt/julia-env',
                 '-i', '--color=yes', '-e', 'import IJulia; IJulia.run_kernel()', '{connection_file}'],
        'display_name': 'Julia (Reader)', 'language': 'julia'}))
