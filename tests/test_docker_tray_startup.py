"""Run the real PowerShell bootstrap against a small controllable Docker CLI."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[1]

@unittest.skipUnless(os.name=='nt','Requires Windows PowerShell and .NET')
class DockerStartupTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp=tempfile.TemporaryDirectory()
        cls.folder=Path(cls.tmp.name)
        source=cls.folder/'FakeDocker.cs'
        source.write_text(r'''
using System;using System.IO;using System.Threading;using System.Runtime.InteropServices;
class FakeDocker {
 [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
 static int Main(string[] args) {
  string dir=Environment.GetEnvironmentVariable("FAKE_DOCKER_TEST");
  File.AppendAllText(Path.Combine(dir,"calls.txt"),GetConsoleWindow()+" "+String.Join(" ",args)+"\n");
  string mode=File.ReadAllText(Path.Combine(dir,"mode.txt"));
  if(args[0]=="warmup") {File.WriteAllText(Path.Combine(dir,"warmup.txt"),"done");return 0;}
  if(mode=="timeout"){Thread.Sleep(10000);return 1;}
  if(args[0]=="desktop") {
   string countFile=Path.Combine(dir,"count.txt");
   int count=File.Exists(countFile)?Int32.Parse(File.ReadAllText(countFile)):0;
   File.WriteAllText(countFile,(count+1).ToString());
   if(mode=="recover" && count>=1)File.WriteAllText(Path.Combine(dir,"ready.txt"),"yes");
   return File.Exists(Path.Combine(dir,"ready.txt"))?0:1;
  }
  if(mode=="ready" || File.Exists(Path.Combine(dir,"ready.txt"))){Console.WriteLine("linux");return 0;}
  Console.Error.WriteLine("engine unavailable");return 1;
 }
}''',encoding='utf-8')
        cls.exe=cls.folder/'FakeDocker.exe'
        compiler=Path(os.environ['SystemRoot'])/'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
        subprocess.run([str(compiler),'/nologo','/out:'+str(cls.exe),str(source)],check=True,capture_output=True)

    @classmethod
    def tearDownClass(cls):cls.tmp.cleanup()

    def run_case(self,mode,attempts=3,containers=None,gpu_paused=False):
        with tempfile.TemporaryDirectory() as directory:
            folder=Path(directory);(folder/'mode.txt').write_text(mode)
            cfg=folder/'config.json'
            services=[{'Id':'code','Execute':str(self.exe),'Arguments':'warmup','WorkingDirectory':directory}]
            if gpu_paused:
                services.append({'Id':'voice','ControlMode':'docker-compose'})
                state=folder/'runtime/tray/gpu-services.json';state.parent.mkdir(parents=True)
                state.write_text(json.dumps({'Version':1,'Paused':True,'Phase':'paused','Entries':[],
                    'Held':[{'ServiceId':'voice','Name':'assistant-voice-1'}],'Errors':[],'Updated':''}))
            cfg.write_text(json.dumps({'Root':directory,'DockerStartup':{
                'Enabled':True,'DockerExecutable':str(self.exe),'Attempts':attempts,
                'RetryDelaySeconds':0,'StartTimeoutSeconds':1,'ProbeTimeoutSeconds':1,'ContainerNames':containers or []},
                'Services':services}),encoding='utf-8')
            env={**os.environ,'FAKE_DOCKER_TEST':directory}
            result=subprocess.run(['powershell.exe','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
                '-File',str(ROOT/'tools/start-docker-from-tray.ps1'),'-Config',str(cfg)],
                env=env,capture_output=True,text=True,timeout=25)
            state=json.loads((folder/'runtime/tray/docker-startup.json').read_text(encoding='utf-8'))
            calls=(folder/'calls.txt').read_text().splitlines()
            self.assertTrue(all(line.startswith('0 ') for line in calls),calls)
            self.assertFalse(any('restart' in line or 'stop' in line for line in calls),calls)
            return result.returncode,state,calls,(folder/'warmup.txt').exists()

    def test_running_engine_is_reused_then_warmed(self):
        code,state,calls,warmed=self.run_case('ready')
        self.assertEqual((code,state['state'],warmed),(0,'ready',True))
        self.assertFalse(any('desktop start' in line for line in calls))

    def test_transient_failure_retries_then_warms(self):
        code,state,calls,warmed=self.run_case('recover')
        self.assertEqual((code,state['state'],warmed),(0,'ready',True))
        self.assertEqual(sum('desktop start' in line for line in calls),2)

    def test_permanent_failure_stops_at_limit_without_warmup(self):
        code,state,calls,warmed=self.run_case('failed')
        self.assertEqual((code,state['state'],warmed),(1,'failed',False))
        self.assertEqual(sum('desktop start' in line for line in calls),3)

    def test_hung_cli_has_a_bounded_timeout(self):
        code,state,calls,warmed=self.run_case('timeout',attempts=1)
        self.assertEqual((code,state['state'],warmed),(1,'failed',False))
        self.assertEqual(sum('desktop start' in line for line in calls),1)

    def test_only_configured_containers_are_restored_before_warmup(self):
        code,state,calls,warmed=self.run_case('ready',containers=['assistant-code-1','assistant-voice-1'])
        self.assertEqual((code,state['state'],warmed),(0,'ready',True))
        restore=[line for line in calls if 'desktop-linux start' in line]
        self.assertEqual(restore,['0 --context desktop-linux start assistant-code-1 assistant-voice-1'])
        self.assertLess(calls.index(restore[0]),next(i for i,line in enumerate(calls) if line.endswith('warmup')))

    def test_gpu_release_survives_bootstrap_even_when_no_restore_entries(self):
        code,state,calls,warmed=self.run_case('ready',containers=['assistant-code-1','assistant-voice-1'],gpu_paused=True)
        self.assertEqual((code,state['state'],warmed),(0,'ready',True))
        self.assertEqual([line for line in calls if 'desktop-linux start' in line],['0 --context desktop-linux start assistant-code-1'])

if __name__=='__main__':unittest.main()
