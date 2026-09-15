"""Real-process integration suite, run inside the isolated runner test container."""
import http.client
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
import unittest


class UnixConnection(http.client.HTTPConnection):
    def connect(self):
        self.sock=socket.socket(socket.AF_UNIX)
        self.sock.settimeout(self.timeout)
        self.sock.connect('/control/python.sock')


@unittest.skipUnless(Path('/runner/service.py').exists(),'requires isolated Python runner container')
class RunnerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.service=subprocess.Popen([sys.executable,'/runner/service.py'])
        for _ in range(100):
            try:
                cls.request('GET','/healthz');return
            except OSError:time.sleep(.05)
        raise RuntimeError('runner did not start')

    @classmethod
    def tearDownClass(cls):cls.service.terminate();cls.service.wait(timeout=5)

    @classmethod
    def request(cls,method,path,body=None):
        c=UnixConnection('runner',timeout=15)
        try:
            c.request(method,path,body=json.dumps(body) if body is not None else None,headers={'Content-Type':'application/json'})
            r=c.getresponse();data=json.loads(r.read())
            return r.status,data
        finally:c.close()

    def setUp(self):self.ids=[]
    def tearDown(self):
        for key in self.ids:self.request('POST','/sessions/'+key+'/command',{'action':'stop'})
        time.sleep(.15)

    def start(self,code,mode='run',breakpoints=None,stdin=''):
        status,data=self.request('POST','/sessions',{'code':code,'mode':mode,'breakpoints':breakpoints or [],'stdin':stdin})
        self.assertEqual(status,200,data);self.ids.append(data['id']);return data['id']

    def wait(self,key,state=None,line=None,revision=-1):
        last=None
        for _ in range(200):
            status,last=self.request('GET','/sessions/'+key)
            self.assertEqual(status,200,last)
            if (state is None or last['state']==state) and (line is None or last.get('line')==line) and last['revision']>revision:return last
            time.sleep(.025)
        self.fail('state timeout: '+str(last))

    def command(self,key,action,**fields):
        status,data=self.request('POST','/sessions/'+key+'/command',{'action':action,**fields})
        self.assertEqual(status,200,data);return data

    def values(self,state,scope='locals'):return {v['name']:v['value'] for v in state[scope]}

    def analyze(self,code,kind,line,column):
        status,data=self.request('POST','/analysis',{'code':code,'kind':kind,'line':line,'column':column})
        self.assertEqual(status,200,data);self.assertFalse(data.get('unavailable'),data);return data

    def test_intellisense_local_variables_and_members(self):
        data=self.analyze('control_points = [1, 2]\ncontrol_p','complete',2,9)
        self.assertIn('control_points',[x['label'] for x in data['items']])
        data=self.analyze('values = [1, 2]\nvalues.app','complete',2,10)
        self.assertIn('append',[x['label'] for x in data['items']])

    def test_intellisense_installed_library_completion(self):
        data=self.analyze('import numpy as np\nnp.ar','complete',2,5)
        self.assertIn('array',[x['label'] for x in data['items']])
        data=self.analyze('import sympy as sp\nsp.sym','complete',2,6)
        self.assertIn('symbols',[x['label'] for x in data['items']])

    def test_intellisense_pandas_constructor_and_dataframe_members(self):
        data=self.analyze('import pandas as pd\npd.DataF','complete',2,8)
        self.assertIn('DataFrame',[x['label'] for x in data['items']])
        code='import pandas as pd\ndf = pd.DataFrame({"x": [1,2]})\ndf.group'
        data=self.analyze(code,'complete',3,8)
        self.assertIn('groupby',[x['label'] for x in data['items']])

    def test_intellisense_scipy_sklearn_networkx(self):
        for code,label in [
            ('from scipy import integrate\nintegrate.qu','quad'),
            ('from sklearn.linear_model import Line','LinearRegression'),
            ('import networkx as nx\nnx.shortest_p','shortest_path')]:
            with self.subTest(library=label):
                lines=code.split('\n');data=self.analyze(code,'complete',len(lines),len(lines[-1]))
                self.assertIn(label,[x['label'] for x in data['items']])

    def test_intellisense_signatures_hover_and_definition(self):
        code='def blend(a, b, t=0.5):\n    """Blend two values."""\n    return a * (1-t) + b*t\nblend(1, '
        data=self.analyze(code,'signature',4,9)
        self.assertEqual(data['signatures'][0]['active'],1);self.assertIn('t=0.5',data['signatures'][0]['label'])
        data=self.analyze(code,'hover',4,2);self.assertIn('Blend two values.',data['info'][0]['doc'])
        data=self.analyze(code,'definition',4,2);self.assertEqual(data['targets'][0]['line'],1)

    def test_intellisense_syntax_error_position(self):
        data=self.analyze('def broken(:\n    pass','diagnostics',1,0)
        self.assertEqual(data['diagnostics'][0]['line'],1);self.assertIn('syntax',data['diagnostics'][0]['message'])
        good=self.analyze('x = 1\nprint(x)','diagnostics',1,0);self.assertEqual(good['diagnostics'],[])

    def test_intellisense_never_executes_edited_source(self):
        marker=Path('/tmp/intelligence-must-not-run')
        code='open("/tmp/intelligence-must-not-run", "w").write("BAD")\nraise RuntimeError("must not execute")\nanswer = 42\nans'
        result=self.analyze(code,'complete',4,3)
        self.assertIn('answer',[x['label'] for x in result['items']]);self.assertFalse(marker.exists())

    def test_intellisense_does_not_consume_debug_session(self):
        key=self.start('x = 1\nprint(x)',mode='debug');paused=self.wait(key,'paused',1)
        self.analyze('hello_world = 1\nhello','complete',2,5)
        status,current=self.request('GET','/sessions/'+key)
        self.assertEqual(status,200);self.assertEqual(current['revision'],paused['revision']);self.assertEqual(current['state'],'paused')

    def test_breakpoint_before_line_next_and_continue(self):
        key=self.start('x = 2\ny = 3\nz = x + y\nprint(z)\n',breakpoints=[3])
        paused=self.wait(key,'paused',3)
        self.assertEqual(self.values(paused),{'x':'2','y':'3'})
        self.command(key,'next');paused=self.wait(key,'paused',4,paused['revision'])
        self.assertEqual(self.values(paused)['z'],'5')
        self.command(key,'continue');done=self.wait(key,'finished')
        self.assertEqual(done['output'],'5\n')

    def test_step_into_inspect_caller_and_step_out(self):
        key=self.start('def double(a):\n    b = a * 2\n    return b\nx = 4\ny = double(x)\nprint(y)\n',breakpoints=[5])
        paused=self.wait(key,'paused',5);self.command(key,'step')
        inside=self.wait(key,'paused',2,paused['revision']);self.assertEqual(self.values(inside),{'a':'4'})
        self.assertEqual([f['name'] for f in inside['stack']],['double','<module>'])
        self.command(key,'frame',frame=1);caller=self.wait(key,'paused',2,inside['revision'])
        self.assertEqual(self.values(caller)['x'],'4')
        self.command(key,'next');next_line=self.wait(key,'paused',3,caller['revision'])
        self.assertEqual(self.values(next_line)['b'],'8')
        self.command(key,'out');returned=self.wait(key,'paused',3,next_line['revision'])
        self.assertEqual(returned['reason'],'return');self.assertEqual(returned['returned'],'8')
        self.command(key,'next');outer=self.wait(key,'paused',6,returned['revision'])
        self.assertEqual(self.values(outer)['y'],'8')
        self.command(key,'continue');self.wait(key,'finished')

    def test_debug_entry_and_update_breakpoints(self):
        key=self.start('x = 0\nfor i in range(3):\n    x += i\nprint(x)\n',mode='debug')
        first=self.wait(key,'paused',1)
        self.command(key,'breakpoints',breakpoints=[3]);self.wait(key,'paused',1,first['revision'])
        self.command(key,'continue');p=self.wait(key,'paused',3)
        self.assertEqual(self.values(p)['i'],'0')
        self.command(key,'continue');p=self.wait(key,'paused',3,p['revision']);self.assertEqual(self.values(p)['i'],'1')
        self.command(key,'continue',breakpoints=[]);done=self.wait(key,'finished');self.assertEqual(done['output'],'3\n')

    def test_stdin_unicode_and_numpy_sympy(self):
        key=self.start('import numpy as np\nimport sympy as sp\nname = input("姓名: ")\na = np.array([1, 2, 3])\nprint(name, a.sum(), sp.factor(sp.Symbol("x")**2 - 1))\n',stdin='读者\n')
        done=self.wait(key,'finished');self.assertIn('读者 6 (x - 1)*(x + 1)',done['output']);self.assertIn('shape=(3,)',self.values(done)['a'])

    def test_pandas_csv_groupby_and_dataframe_debugging(self):
        code='''import numpy as np
import pandas as pd
from io import StringIO
df = pd.read_csv(StringIO("team,value\\nA,1\\nA,3\\nB,6\\n"))
df["square"] = np.square(df["value"])
summary = df.groupby("team")["value"].mean()
print(summary.to_dict())
'''
        key=self.start(code,breakpoints=[6]);paused=self.wait(key,'paused',6)
        frame=self.values(paused)['df'];self.assertIn('DataFrame shape=(3, 3)',frame);self.assertIn("'square'",frame);self.assertIn('36',frame)
        self.command(key,'next');stepped=self.wait(key,'paused',7,paused['revision'])
        self.assertIn('Series length=2',self.values(stepped)['summary']);self.assertIn("'A' | 2.0",self.values(stepped)['summary'])
        self.command(key,'continue');self.assertIn("{'A': 2.0, 'B': 6.0}",self.wait(key,'finished')['output'])

    def test_pandas_preview_is_bounded_and_avoids_user_repr(self):
        code='''import pandas as pd
class Noisy:
    def __repr__(self):
        raise RuntimeError("USER_REPR_MUST_NOT_RUN")
df = pd.DataFrame({"object": [Noisy()] * 100, "value": range(100)})
series = df["object"]
print("ready")
'''
        done=self.wait(self.start(code),'finished');values=self.values(done)
        self.assertIn('DataFrame shape=(100, 2)',values['df']);self.assertIn('<__main__.Noisy>',values['df'])
        self.assertIn('…',values['df']);self.assertLessEqual(len(values['df']),1200)
        self.assertIn('Series length=100',values['series']);self.assertNotIn('USER_REPR_MUST_NOT_RUN',done['output'])

    def test_scientific_libraries_work_together_under_resource_limits(self):
        code='''import numpy as np
import pandas as pd
import sympy as sp
from scipy.integrate import quad
from scipy.interpolate import CubicSpline
from sklearn.linear_model import LinearRegression
import networkx as nx
area = quad(lambda x: x*x, 0, 1)[0]
curve = CubicSpline([0,1,2], [0,1,4])
model = LinearRegression().fit([[0],[1],[2]], [1,3,5])
graph = nx.path_graph(4)
print("integral", round(area, 6))
print("spline", float(curve(0.5)))
print("regression", round(float(model.predict([[3]])[0]), 6))
print("path", nx.shortest_path(graph, 0, 3))
'''
        done=self.wait(self.start(code),'finished');out=done['output']
        self.assertIn('integral 0.333333',out);self.assertIn('spline 0.25',out)
        self.assertIn('regression 7.0',out);self.assertIn('path [0, 1, 2, 3]',out)

    def test_errors_keep_line_and_variables(self):
        key=self.start('x = 7\ny = 0\nz = x / y\n');error=self.wait(key,'error')
        self.assertEqual(error['line'],3);self.assertEqual(self.values(error)['x'],'7');self.assertIn('ZeroDivisionError',error['detail'])

    def test_stop_infinite_loop_releases_session(self):
        key=self.start('while True:\n    pass\n');self.command(key,'stop');self.wait(key,'stopped')
        time.sleep(.15)
        second=self.start('print("recovered")');self.assertIn('recovered',self.wait(second,'finished')['output'])

    def test_output_limit_terminates_process(self):
        key=self.start('while True:\n    print("x" * 4000)\n');data=self.wait(key,'error')
        self.assertLessEqual(len(data['output']),64000);self.assertIn('64 KB',data['detail'])

    def test_sandbox_has_no_credentials_network_or_control_access(self):
        code='''import os, socket
print("uid", os.getuid())
print("assistant_data", os.path.exists("/data"))
print("docker_socket", os.path.exists("/var/run/docker.sock"))
print("caps", [line.strip() for line in open("/proc/self/status") if line.startswith("CapEff:")][0])
try:
    s = socket.socket(socket.AF_UNIX); s.connect("/control/python.sock")
    print("CONTROL_ACCESS_BAD")
except PermissionError:
    print("control denied")
try:
    socket.create_connection(("10.0.0.1", 9540), timeout=1)
    print("NETWORK_ACCESS_BAD")
except OSError:
    print("network denied")
print("proxy", any("PROXY" in k for k in os.environ))
'''
        done=self.wait(self.start(code),'finished');out=done['output']
        self.assertIn('assistant_data False',out);self.assertIn('docker_socket False',out)
        self.assertIn('0000000000000000',out);self.assertIn('control denied',out);self.assertIn('network denied',out)
        self.assertIn('proxy False',out);self.assertNotIn('_BAD',out)

    def test_resource_caps_and_session_concurrency(self):
        key=self.start('import resource\na = resource.getrlimit(resource.RLIMIT_AS)[0]\np = resource.getrlimit(resource.RLIMIT_NPROC)[0]\nprint(a, p)\n',mode='debug')
        self.wait(key,'paused');status,_=self.request('POST','/sessions',{'code':'pass'})
        self.assertEqual(status,409);self.command(key,'continue')
        self.assertIn('536870912 16',self.wait(key,'finished')['output'])

    def test_temporary_files_are_removed_after_exit(self):
        key=self.start('open("test.txt", "w").write("temporary")\nprint("done")')
        self.wait(key,'finished')
        for _ in range(50):
            if not (Path('/runs')/key).exists():break
            time.sleep(.02)
        self.assertFalse((Path('/runs')/key).exists())


if __name__=='__main__':unittest.main(verbosity=2)
