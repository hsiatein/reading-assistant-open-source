import json, subprocess
from pathlib import Path
def version(args):
    p = subprocess.run(args, capture_output=True, text=True, timeout=30)
    if p.returncode: raise RuntimeError(p.stderr)
    return (p.stdout or p.stderr).strip().splitlines()[0]
data = {"verilator": version(['verilator','--version']), "modelica": version(['omc','--version']),
        "renode": version(['/opt/renode/renode','--version']), "circuitjs": '5bdb1296ce6a',
        "gcc": version(['riscv64-unknown-elf-gcc','--version'])}
assert Path('/opt/circuitjs/circuitjs1/circuitjs1.nocache.js').is_file()
assert Path('/opt/modelica/Modelica 4.0.0/package.mo').is_file(), 'Modelica library was not installed'
Path('/runner/versions.json').write_text(json.dumps(data))
