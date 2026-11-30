"""Launch a detached console program without creating a Windows terminal window."""
import argparse
import datetime
import json
import os
from pathlib import Path
import subprocess

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cwd', required=True)
    parser.add_argument('--stdout', required=True)
    parser.add_argument('--stderr', required=True)
    parser.add_argument('command', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    command = args.command[1:] if args.command[:1] == ['--'] else args.command
    if not command: parser.error('An executable is required.')
    for name in (args.stdout, args.stderr): Path(name).parent.mkdir(parents=True, exist_ok=True)
    with open(args.stdout, 'ab', buffering=0) as out, open(args.stderr, 'ab', buffering=0) as err:
        process = subprocess.Popen(command, cwd=args.cwd, stdin=subprocess.DEVNULL,
            stdout=out, stderr=err, close_fds=True,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0)
    print(json.dumps({'pid': process.pid, 'started': datetime.datetime.now(datetime.timezone.utc).isoformat(),
                      'executable': str(Path(command[0]).resolve())}))

if __name__ == '__main__': main()
