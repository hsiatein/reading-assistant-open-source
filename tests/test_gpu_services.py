"""Run real PowerShell controls against a stateful, console-free fake Docker CLI."""
import json, os, subprocess, tempfile, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

@unittest.skipUnless(os.name == 'nt', 'Windows PowerShell/.NET required')
class GpuControlTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(); cls.folder = Path(cls.tmp.name)
        source = cls.folder / 'FakeDocker.cs'
        source.write_text(r'''
using System;using System.IO;using System.Linq;using System.Collections.Generic;using System.Web.Script.Serialization;using System.Runtime.InteropServices;
class Container {public string Id,Name,Service,Project;public bool Running,Gpu;}
class Database {public Container[] Containers;public string FailStop,FailStart,UncertainStop;}
class FakeDocker {
 [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
 static int Main(string[] all) {
  var json=new JavaScriptSerializer();string dir=Environment.GetEnvironmentVariable("FAKE_GPU_DOCKER");
  File.AppendAllText(Path.Combine(dir,"calls.jsonl"),json.Serialize(new{console=GetConsoleWindow().ToInt64(),args=all})+"\n");
  var path=Path.Combine(dir,"db.json");var db=json.Deserialize<Database>(File.ReadAllText(path));
  if(all.Length<3||all[0]!="--context"||all[1]!="desktop-linux")return 8;
  var args=all.Skip(2).ToArray();string command=args[0];
  if(command=="compose") {foreach(var c in db.Containers.Where(c=>c.Service==args.Last()))Console.WriteLine(c.Id);return 0;}
  var item=db.Containers.FirstOrDefault(c=>c.Id==args.Last());if(item==null){Console.Error.WriteLine("container missing");return 4;}
  if(command=="inspect") {
   Console.WriteLine(json.Serialize(new[]{new{Id=item.Id,Name="/"+item.Name,State=new{Running=item.Running},
    Config=new{Labels=new Dictionary<string,string>{{"com.docker.compose.service",item.Service},{"com.docker.compose.project",item.Project}}},
    HostConfig=new{Devices=item.Gpu?new[]{new{PathOnHost="/dev/dxg"}}:new object[0],DeviceRequests=new object[0]}}}));return 0;
  }
  if(command!="start"&&command!="stop")return 7;
  if(command=="stop") {
   string snapshot=Path.Combine(dir,"runtime","tray","gpu-services.json");
   if(!File.Exists(snapshot)||!File.ReadAllText(snapshot).Contains(item.Id)){Console.Error.WriteLine("snapshot not saved before stop");return 9;}
   if(db.FailStop==item.Service){Console.Error.WriteLine("simulated stop failure");return 3;}
   item.Running=false;
  } else {if(db.FailStart==item.Service){Console.Error.WriteLine("simulated start failure");return 3;}item.Running=true;}
  File.WriteAllText(path,json.Serialize(db));
  if(command=="stop"&&db.UncertainStop==item.Service){Console.Error.WriteLine("reply lost after stop");return 5;}
  Console.WriteLine(item.Name);return 0;
 }
}''', encoding='utf-8')
        cls.exe = cls.folder / 'FakeDocker.exe'
        compiler = Path(os.environ['SystemRoot'])/'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
        subprocess.run([str(compiler),'/nologo','/reference:System.Web.Extensions.dll','/out:'+str(cls.exe),str(source)],check=True,capture_output=True)

    @classmethod
    def tearDownClass(cls): cls.tmp.cleanup()

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='GPU control with spaces ')
        self.addCleanup(self.temp.cleanup); self.root = Path(self.temp.name)
        self.config = self.root/'config.json'
        self.db = {'Containers': [{'Id':str(i+1)*64,'Name':f'reading-{name}-{name}-1','Service':name,
                   'Project':'reading-'+name,'Running':True,'Gpu':name!='code'}
                   for i,name in enumerate(['voice','ocr','asr','code'])]}
        self.save_db()
        services=[]
        for name in ['voice','ocr','asr','code']:
            compose=self.root/(name+'.yaml');compose.write_text('test')
            env=self.root/(name+'.env');env.write_text('test')
            services.append(dict(Id=name,ControlMode='docker-compose',ComposeService=name,
                                 ComposeFile=str(compose),ComposeEnvFile=str(env)))
        self.config.write_text(json.dumps(dict(Root=str(self.root),Services=services,
             DockerStartup=dict(DockerExecutable=str(self.exe)))),encoding='utf-8')

    def save_db(self): (self.root/'db.json').write_text(json.dumps(self.db),encoding='utf-8')
    def load_db(self): self.db=json.loads((self.root/'db.json').read_text(encoding='utf-8'));return self.db
    def state(self): return json.loads((self.root/'runtime/tray/gpu-services.json').read_text(encoding='utf-8'))
    def calls(self):
        path=self.root/'calls.jsonl'
        return [json.loads(s) for s in path.read_text().splitlines()] if path.exists() else []
    def mutations(self): return [(r['args'][2],r['args'][-1]) for r in self.calls() if r['args'][2] in ('stop','start')]
    def run_action(self,action,expect=0):
        result=subprocess.run(['powershell.exe','-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
           '-File',str(ROOT/'tools/gpu-services.ps1'),'-Config',str(self.config),'-Action',action],
           env={**os.environ,'FAKE_GPU_DOCKER':str(self.root)},capture_output=True,timeout=30)
        self.assertEqual(result.returncode,expect,result.stdout.decode(errors='replace')+result.stderr.decode(errors='replace'))
        self.assertTrue(all(row['console']==0 for row in self.calls()))

    def test_release_and_restore_only_running_gpu_containers(self):
        self.db['Containers'][2]['Running']=False;self.save_db()
        self.run_action('release');state=self.state()
        self.assertTrue(state['Paused']);self.assertEqual(len(state['Entries']),2)
        self.assertEqual(len(state['Held']),3)
        self.assertTrue(self.load_db()['Containers'][3]['Running'])
        self.run_action('restore');self.assertFalse(self.state()['Paused'])
        self.assertEqual([c['Running'] for c in self.load_db()['Containers']],[True,True,False,True])
        self.assertEqual([m[0] for m in self.mutations()],['stop','stop','start','start'])

    def test_repeated_release_preserves_restore_snapshot(self):
        self.run_action('release');self.run_action('release')
        self.assertEqual(len(self.state()['Entries']),3)
        self.assertEqual(len(self.mutations()),3)
        self.run_action('restore');self.run_action('restore')
        self.assertEqual(len(self.mutations()),6)

    def test_stop_failure_and_uncertain_stop_keep_recovery_information(self):
        self.db['FailStop']='ocr';self.db['UncertainStop']='asr';self.save_db()
        self.run_action('release',expect=1)
        state=self.state();self.assertEqual(state['Phase'],'release-failed');self.assertEqual(len(state['Entries']),3)
        self.run_action('restore');self.assertFalse(self.state()['Paused'])
        self.assertTrue(all(c['Running'] for c in self.load_db()['Containers']))

    def test_partial_restore_keeps_only_failures_for_retry(self):
        self.run_action('release');self.load_db();self.db['FailStart']='ocr';self.save_db()
        self.run_action('restore',expect=1)
        self.assertEqual([e['ServiceId'] for e in self.state()['Entries']],['ocr'])
        self.load_db();self.db['FailStart']='';self.save_db();self.run_action('restore')
        self.assertFalse(self.state()['Paused'])
        self.assertEqual(sum(cmd=='start' for cmd,_ in self.mutations()),4)

    def test_cpu_container_mislabel_is_rejected_before_any_stop(self):
        self.db['Containers'][1]['Gpu']=False;self.save_db()
        self.run_action('release',expect=1);self.assertEqual(self.mutations(),[])

    def test_renamed_or_replaced_container_is_not_started(self):
        self.run_action('release');self.load_db();self.db['Containers'][0]['Name']='unrelated';self.save_db()
        self.run_action('restore',expect=1)
        self.assertEqual([e['ServiceId'] for e in self.state()['Entries']],['voice'])
        self.assertNotIn(('start','1'*64),self.mutations())

    def test_invalid_snapshot_is_not_overwritten(self):
        path=self.root/'runtime/tray/gpu-services.json';path.parent.mkdir(parents=True);path.write_text('{broken')
        self.run_action('release',expect=1);self.assertEqual(path.read_text(),'{broken');self.assertEqual(self.mutations(),[])

    def test_empty_release_does_not_start_previously_stopped_services(self):
        for c in self.db['Containers'][:3]:c['Running']=False
        self.save_db();self.run_action('release');self.assertTrue(self.state()['Paused'])
        self.assertEqual(self.state()['Entries'],[]);self.run_action('restore');self.assertEqual(self.mutations(),[])

if __name__=='__main__':unittest.main()
