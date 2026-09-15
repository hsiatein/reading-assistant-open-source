"""Initialize only this deployment's empty Codex home; never import host credentials."""
import os,sys,shutil
from pathlib import Path

home=Path(os.environ['CODEX_HOME']);home.mkdir(parents=True,exist_ok=True,mode=0o700)
config=home/'config.toml'
if not config.exists():shutil.copyfile('/app/codex.example.toml',config)
os.execvp(sys.argv[1],sys.argv[1:])
