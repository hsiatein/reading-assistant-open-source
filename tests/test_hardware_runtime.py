"""Opt-in tests against a real hardware worker, or the NAS same-origin proxy."""
import json,math,os,re,time,unittest,urllib.request,urllib.error
from pathlib import Path
BASE=os.environ.get('HARDWARE_TEST_URL','').rstrip('/')
OPENER=urllib.request.build_opener(urllib.request.ProxyHandler({}))
EXAMPLES=json.loads((Path(__file__).parents[1]/'hardware-runner/web/examples.json').read_text(encoding='utf-8'))
def api(path,body=None,raw=False):
    request=urllib.request.Request(BASE+path,data=None if body is None else json.dumps(body).encode(),headers={'X-Book-Assistant':'1','Content-Type':'application/json'})
    with OPENER.open(request,timeout=30) as r:return r.read() if raw else json.load(r)
def wait(key,state='finished',timeout=180):
    until=time.monotonic()+timeout
    while time.monotonic()<until:
        s=api('/sessions/'+key)
        if s['state']==state:return s
        if s['state'] in ('error','stopped','expired','finished'):raise AssertionError(s)
        time.sleep(.2)
    raise AssertionError('session timed out: '+str(s))

@unittest.skipUnless(BASE,'set HARDWARE_TEST_URL for real integration tests')
class HardwareRuntime(unittest.TestCase):
    def tearDown(self):
        if getattr(self,'key',None):
            try:api('/sessions/'+self.key+'/command',{'action':'stop'})
            except Exception:pass
    def start(self,kind,code,**kw):
        s=api('/sessions',{'kind':kind,'code':code,**kw});self.key=s['id'];return self.key
    def test_01_tools_assets(self):
        h=api('/healthz');self.assertTrue(h['ready']);self.assertEqual(set(h['tools']),{'verilator','renode','modelica','circuitjs','gcc'})
        self.assertIn(b'HARDWARE LAB',api('/lab/index.html',raw=True));html=api('/circuit/circuitjs.html',raw=True)
        self.assertIn(b'nocache.js',html);self.assertNotIn(b'serviceWorker.register',html)
        loader=api('/circuit/circuitjs1/circuitjs1.nocache.js',raw=True)
        builds=set(re.findall(rb'[A-F0-9]{32}',loader));self.assertTrue(builds)
        for build in builds:
            compiled=api('/circuit/circuitjs1/'+build.decode()+'.cache.js',raw=True)
            self.assertIn(b'exportCircuit',compiled);self.assertIn(b'importCircuit',compiled)
        self.assertTrue(api('/circuit/circuitjs1/gwt/clean/clean.css',raw=True));self.assertIn('renode',api('/lab/examples.json'))
    def test_02_verilator_waveform(self):
        s=wait(self.start('verilator',EXAMPLES['verilator'][0]['code']));r=s['result'];self.assertEqual(r['kind'],'wave')
        clk=next(x for x in r['signals'] if x['name'].endswith('.clk'));self.assertGreater(len(clk['values']),10)
        self.assertIn(b'$enddefinitions',api('/sessions/'+self.key+'/files/wave.vcd',raw=True))
    def test_03_modelica_rc(self):
        s=wait(self.start('modelica',EXAMPLES['modelica'][0]['code'],duration=2));r=s['result'];i=r['names'].index('v')
        self.assertAlmostEqual(r['rows'][-1][i],5*(1-math.exp(-2)),places=3)
        self.assertTrue(api('/sessions/'+self.key+'/files/result.csv',raw=True))
    def test_04_modelica_standard_library(self):
        s=wait(self.start('modelica',EXAMPLES['modelica'][2]['code'],duration=3))
        self.assertIn('mass.s',s['result']['names'])
    def test_05_renode_uart(self):
        s=wait(self.start('renode',EXAMPLES['renode'][0]['code']))
        self.assertIn('01234',s['uart'])
    def test_06_renode_debug_memory_and_step(self):
        wait(self.start('renode',EXAMPLES['renode'][0]['code'],mode='debug'),state='paused')
        until=time.monotonic()+15
        while time.monotonic()<until:
            s=api('/sessions/'+self.key)
            if s['registers']:break
            time.sleep(.1)
        self.assertTrue(s['registers']);self.assertTrue(s['assembly'])
        r=api('/sessions/'+self.key+'/command',{'action':'memory','address':'0x80000000'});self.assertTrue(r['memory'])
        line=s['line'];api('/sessions/'+self.key+'/command',{'action':'next'});s=wait(self.key,state='paused');self.assertNotEqual(s['line'],line)
        api('/sessions/'+self.key+'/command',{'action':'continue'});self.assertIn('01234',wait(self.key)['uart'])
    def test_07_source_error(self):
        key=self.start('verilator','module Main; definitely not valid; endmodule');until=time.monotonic()+30
        while time.monotonic()<until:
            s=api('/sessions/'+key)
            if s['state']=='error':break
            time.sleep(.2)
        self.assertEqual(s['state'],'error');self.assertIn('Error',s['output'])
    def test_08_busy_and_stop(self):
        wait(self.start('renode','int main(void) { volatile int i=0; while(1) ++i; }',mode='debug'),state='paused')
        with self.assertRaises(urllib.error.HTTPError) as e:api('/sessions',{'kind':'modelica','code':'model Main end Main;'})
        self.assertEqual(e.exception.code,409)
        s=api('/sessions/'+self.key+'/command',{'action':'stop'});self.assertEqual(s['state'],'stopped')
    def test_09_source_breakpoint_instruction_and_pause(self):
        s=wait(self.start('renode',EXAMPLES['renode'][0]['code'],breakpoints=[12]),state='paused')
        self.assertEqual(s['line'],12);self.assertTrue(s['locals'])
        api('/sessions/'+self.key+'/command',{'action':'instruction'});wait(self.key,state='paused')
        api('/sessions/'+self.key+'/command',{'action':'step'});wait(self.key,state='paused')
        api('/sessions/'+self.key+'/command',{'action':'stop'})
        wait(self.start('renode','int main(void) {\n volatile int i=0;\n while(1) ++i;\n}',mode='debug'),state='paused')
        api('/sessions/'+self.key+'/command',{'action':'continue'})
        time.sleep(.1);api('/sessions/'+self.key+'/command',{'action':'pause'})
        s=wait(self.key,state='paused');self.assertTrue(s['registers'])

if __name__=='__main__':unittest.main(verbosity=2)
