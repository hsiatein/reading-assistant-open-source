"""Actual Windows process tests: console suppression, exit codes and pipe handling."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

ROOT=Path(__file__).resolve().parents[1]

@unittest.skipUnless(os.name=='nt','Windows process flags are required')
class WindowsBackgroundTests(unittest.TestCase):
    def test_detached_python_has_no_console_and_preserves_arguments(self):
        with tempfile.TemporaryDirectory() as directory:
            folder=Path(directory);script=folder/'child with spaces.py'
            script.write_text('import ctypes,json,sys\nprint(json.dumps({"console":ctypes.windll.kernel32.GetConsoleWindow(),"args":sys.argv[1:]}),flush=True)\nprint("test-error",file=sys.stderr,flush=True)\n',encoding='utf-8')
            out=folder/'out.log';err=folder/'err.log'
            result=subprocess.run([sys.executable,str(ROOT/'tools/launch_hidden.py'),'--cwd',directory,'--stdout',str(out),'--stderr',str(err),'--',sys.executable,str(script),'hello world','中文'],capture_output=True,text=True,check=True)
            self.assertGreater(json.loads(result.stdout)['pid'],0)
            deadline=time.monotonic()+8
            while time.monotonic()<deadline and (not out.exists() or not out.stat().st_size or not err.stat().st_size):time.sleep(.05)
            record=json.loads(out.read_text());self.assertEqual(record,{'console':0,'args':['hello world','中文']})
            self.assertEqual(err.read_text().strip(),'test-error')

    def test_job_wrapper_keeps_errors_and_exit_codes_without_console(self):
        compiler=Path(os.environ['SystemRoot'])/'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
        with tempfile.TemporaryDirectory() as directory:
            folder=Path(directory);exe=folder/'tray.exe';child=folder/'probe.py'
            subprocess.run([str(compiler),'/nologo','/target:winexe','/out:'+str(exe),'/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll','/reference:System.Web.Extensions.dll',str(ROOT/'tools/ServiceTray.cs')],capture_output=True,check=True)
            child.write_text('import ctypes,sys\nprint(ctypes.windll.kernel32.GetConsoleWindow(),flush=True)\nprint("expected-error",file=sys.stderr,flush=True)\nsys.exit(7)\n')
            cfg=folder/'test.json';cfg.write_text(json.dumps({'Root':directory,'Services':[{'Id':'test','Execute':sys.executable,'Arguments':subprocess.list2cmdline([str(child)]),'WorkingDirectory':directory}]}))
            result=subprocess.run([str(exe),'--job',str(cfg),'test'],timeout=15)
            self.assertEqual(result.returncode,7)
            self.assertEqual((folder/'runtime/tray/test.stdout.log').read_text().strip(),'0')
            self.assertEqual((folder/'runtime/tray/test.stderr.log').read_text().strip(),'expected-error')
            self.assertEqual(json.loads((folder/'runtime/tray/test.json').read_text())['exitCode'],7)

if __name__=='__main__':unittest.main()
