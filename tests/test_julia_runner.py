"""Integration checks against the isolated PC code service, never against the host Julia process."""
import io
import json
import os
import time
import unittest
import urllib.request
import urllib.error
from PIL import Image


@unittest.skipUnless(os.getenv('JULIA_TEST_URL'), 'requires isolated Julia service')
class JuliaRunnerTests(unittest.TestCase):
    def setUp(self):
        self.keys = []

    def tearDown(self):
        for key in self.keys:
            self.request('/sessions/' + key + '/command', {'action': 'stop'})
        time.sleep(.3)

    def request(self, path, body=None, raw=False):
        request = urllib.request.Request(os.environ['JULIA_TEST_URL'].rstrip('/')+path,
            data=json.dumps(body).encode() if body is not None else None,
            headers={'Content-Type': 'application/json', 'X-Book-Assistant': '1'})
        with urllib.request.urlopen(request, timeout=115) as response:
            value = response.read()
            return value if raw else json.loads(value)

    def start(self, code, **options):
        data = self.request('/sessions', {'code': code, **options})
        self.keys.append(data['id'])
        return data['id']

    def wait(self, key, state, line=None, revision=-1, seconds=100):
        deadline = time.monotonic()+seconds
        data = None
        while time.monotonic() < deadline:
            data = self.request('/sessions/'+key)
            if data['state'] == state and (line is None or data['line'] == line) and data['revision'] > revision:
                return data
            if data['state'] in ('error', 'stopped', 'finished', 'expired') and data['state'] != state:
                self.fail(str(data))
            time.sleep(.2)
        self.fail('Julia timeout: '+str(data))

    def command(self, key, action, **options):
        return self.request('/sessions/'+key+'/command', {'action': action, **options})

    def analyze(self, code, kind, line=None, column=None):
        lines = code.split('\n')
        return self.request('/analysis', {'code': code, 'kind': kind, 'line': line or len(lines),
                                          'column': len(lines[-1]) if column is None else column})

    def test_01_linear_algebra_statistics_and_numerical_libraries(self):
        code = '''using LinearAlgebra, Statistics, QuadGK, Roots, FFTW
A = [3.0 1.0; 1.0 2.0]
b = [9.0, 8.0]
x = A \\ b
@assert norm(A*x-b) < 1e-10
@assert mean([1,2,3]) == 2
@assert abs(quadgk(sin, 0, π)[1]-2) < 1e-8
@assert abs(find_zero(x->x^2-2, 1.0)-sqrt(2)) < 1e-8
@assert abs(fft([1,1,1,1])[1]-4) < 1e-8
println("numerics-ok ", x)
'''
        done = self.wait(self.start(code), 'finished')
        self.assertIn('numerics-ok', done['output'])

    def test_02_stdin_and_runtime_errors(self):
        done = self.wait(self.start('println("你好，", readline())', stdin='读者\n'), 'finished')
        self.assertIn('你好，读者', done['output'])
        failed = self.wait(self.start('error("intentional-julia-error")'), 'error')
        self.assertIn('intentional-julia-error', failed['output'])

    def test_03_breakpoint_variables_and_next(self):
        key = self.start('x = 2\ny = 3\nz = x + y\nprintln(z)\n', breakpoints=[3])
        paused = self.wait(key, 'paused', 3)
        values = {v['name']: v['value'] for v in paused['locals']+paused['globals']}
        self.assertEqual(values['x'], '2')
        self.assertEqual(values['y'], '3')
        self.command(key, 'next')
        stepped = self.wait(key, 'paused', 4, paused['revision'])
        values = {v['name']: v['value'] for v in stepped['locals']+stepped['globals']}
        self.assertEqual(values['z'], '5')
        self.command(key, 'continue')
        self.assertIn('5', self.wait(key, 'finished')['output'])

    def test_04_step_into_frame_and_out(self):
        key = self.start('function twice(a)\n    b = a * 2\n    return b\nend\nx = 4\ny = twice(x)\nprintln(y)\n', breakpoints=[6])
        paused = self.wait(key, 'paused', 6)
        self.command(key, 'step')
        inside = self.wait(key, 'paused', 2, paused['revision'])
        self.assertTrue(any('twice' in f['name'] for f in inside['stack']))
        self.assertEqual({v['name']: v['value'] for v in inside['locals']}['a'], '4')
        self.command(key, 'frame', frame=1)
        caller = self.wait(key, 'paused', 2, inside['revision'])
        self.assertEqual(caller['selected_frame'], 1)
        self.command(key, 'out')
        self.wait(key, 'paused', revision=caller['revision'])
        self.command(key, 'continue')
        self.assertIn('8', self.wait(key, 'finished')['output'])

    def test_05_stop_and_isolation(self):
        key = self.start('while true\nend')
        self.command(key, 'stop')
        self.wait(key, 'stopped')
        time.sleep(.5)
        code = '''using Sockets
try
    connect(ip"1.1.1.1", 80)
    error("network unexpectedly available")
catch e
    @assert e isa Base.IOError
end
@assert !ispath("/data/reader.sqlite3")
println("isolated-ok")
'''
        self.assertIn('isolated-ok', self.wait(self.start(code), 'finished')['output'])

    def test_06_plots_png(self):
        key = self.start('using Plots\nx = range(0, 2π; length=50)\ndisplay(plot(x, sin.(x); label="sin(x)"))\n')
        done = self.wait(key, 'finished')
        self.assertEqual(done['figures'], ['1'])
        raw = self.request('/sessions/'+key+'/figures/1', raw=True)
        with Image.open(io.BytesIO(raw)) as picture:
            self.assertGreaterEqual(picture.width, 100)
            self.assertEqual(picture.format, 'PNG')

    def test_07_static_completion_never_executes_source(self):
        code = 'write("/tmp/julia-analysis-must-not-run", "bad")\nanswer_for_reader = 42\nanswer_for'
        result = self.analyze(code, 'complete')
        self.assertFalse(result.get('unavailable'), result)
        self.assertIn('answer_for_reader', [v['label'] for v in result['items']])
        key = self.start('@assert !isfile("/tmp/julia-analysis-must-not-run")\nprintln("analysis-safe")')
        self.assertIn('analysis-safe', self.wait(key, 'finished')['output'])

    def test_08_completion_hover_definition_and_syntax(self):
        result = self.analyze('using LinearAlgebra\neige', 'complete')
        self.assertIn('eigen', [v['label'] for v in result['items']])
        code = 'function blend(a, b)\n    return (a+b)/2\nend\nblend(1, 2)'
        definition = self.analyze(code, 'definition', 4, 2)
        self.assertEqual(definition['targets'][0]['line'], 1)
        hover = self.analyze(code, 'hover', 4, 2)
        self.assertTrue(hover['info'])
        signature = self.analyze(code, 'signature', 4, 8)
        self.assertTrue(signature['signatures'])
        errors = self.analyze('x = (1 +', 'diagnostics', 1, 0)
        self.assertTrue(errors['diagnostics'])

    def test_09_debug_entry_and_invalid_breakpoints(self):
        key = self.start('x = 1\nprintln(x)', mode='debug')
        self.wait(key, 'paused', 1)
        with self.assertRaises(urllib.error.HTTPError) as error:
            self.command(key, 'breakpoints', breakpoints=[999])
        self.assertEqual(error.exception.code, 400)
        self.assertEqual(self.request('/sessions/'+key)['state'], 'paused')


if __name__ == '__main__':
    unittest.main(verbosity=2)
