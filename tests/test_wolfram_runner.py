import importlib.util
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'wolfram-runner'))
from runtime import Runtime
from symbols import analysis


class HintTests(unittest.TestCase):
    def test_completion_and_definitions_do_not_execute_code(self):
        d = analysis({'code': 'localValue = 3;\nIntegr', 'line': 2, 'column': 6, 'kind': 'complete'})
        self.assertIn('Integrate', [r['label'] for r in d['items']])
        d = analysis({'code': 'localValue = 3;\nlocalValue', 'line': 2, 'column': 7, 'kind': 'definition'})
        self.assertEqual(d['targets'][0]['line'], 1)

    def test_signature_handles_nested_list_and_quoted_brackets(self):
        d = analysis({'code': 'Plot[Sin[x], {x, 0, 1}', 'line': 1, 'column': 99, 'kind': 'signature'})
        self.assertIn('Plot[', d['signatures'][0]['label'])
        self.assertEqual(d['signatures'][0]['active'], 1)

    def test_debug_and_stdin_are_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            runtime = Runtime(sys.executable, tmp)
            for extra in [{'mode': 'debug'}, {'breakpoints': [1]}, {'stdin': 'abc'}, {'timeout_seconds': 1000}]:
                with self.assertRaises(ValueError): runtime.start({'code': '1+1', **extra})


@unittest.skipUnless(os.name == 'nt' and os.getenv('WOLFRAM_TEST_KERNEL'), 'requires the optional local Wolfram installation')
class NativeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.runtime = Runtime(os.environ['WOLFRAM_TEST_KERNEL'], self.tmp.name)

    def tearDown(self):
        self.runtime.close()
        deadline = time.monotonic() + 8
        while self.runtime.slot.locked() and time.monotonic() < deadline: time.sleep(.1)
        self.tmp.cleanup()

    def run_code(self, code, seconds=15):
        s = self.runtime.start({'code': code, 'timeout_seconds': seconds})
        deadline = time.monotonic() + seconds + 35
        while s['state'] == 'running' and time.monotonic() < deadline:
            time.sleep(.2); s = self.runtime.state(s['id'])
        self.assertNotEqual(s['state'], 'running')
        while self.runtime.slot.locked() and time.monotonic() < deadline: time.sleep(.05)
        return s

    def test_symbolic_print_variables_and_tex(self):
        s = self.run_code('a = Integrate[Sin[x], x]; Print[Solve[x^2 == 2, x]]; a')
        self.assertEqual(s['state'], 'finished', s)
        self.assertIn('-Cos[x]', s['output']); self.assertIn('Sqrt[2]', s['output'])
        self.assertIn('a', [v['name'] for v in s['locals']]); self.assertTrue(s['latex'])

    def test_independent_kernels_and_function_definitions(self):
        s = self.run_code('f[t_] := t^2; localValue = 9; f[3]')
        self.assertEqual(s['state'], 'finished', s); self.assertIn('9', s['output'])
        s = self.run_code('localValue'); self.assertEqual(s['output'], 'localValue')

    def test_greek_symbols_splines_and_limits(self):
        s = self.run_code(r'\[Alpha] = 2; Print[Limit[Sin[x]/x, x -> 0]]; Print[BSplineFunction[{{0, 0}, {1, 1}, {2, 0}}][.5]]; \[Alpha]')
        self.assertEqual(s['state'], 'finished', s); self.assertTrue(s['output'].startswith('1'))
        self.assertIn('2', s['output']); self.assertNotIn('BSplineFunction', s['output'])

    def test_file_network_process_dynamic_and_context_access_are_rejected(self):
        for code in ['Run["echo forbidden"]', 'Import["https://example.com"]',
                     'ToExpression["1+1"]', 'Get["missing.wl"]',
                     'ReadingAssistant`request', 'Unprotect[Print]']:
            with self.subTest(code=code):
                s = self.run_code(code); self.assertEqual(s['state'], 'error', s); self.assertIn('未开放', s['detail'])

    def test_timeout_stop_and_single_slot(self):
        s = self.run_code('While[True, Null]', 1)
        self.assertEqual(s['state'], 'error', s); self.assertIn('时间', s['detail'])
        s = self.runtime.start({'code': 'Pause[30]', 'timeout_seconds': 40})
        with self.assertRaises(BlockingIOError): self.runtime.start({'code': '2+2'})
        self.runtime.stop(s['id'])
        deadline = time.monotonic() + 6
        while self.runtime.state(s['id'])['state'] == 'running' and time.monotonic() < deadline: time.sleep(.1)
        self.assertEqual(self.runtime.state(s['id'])['state'], 'stopped')

    def test_plot_exports_a_real_png(self):
        s = self.run_code('Plot[Sin[x], {x, 0, 2 Pi}]', 45)
        self.assertEqual(s['state'], 'finished', s); self.assertEqual(s['figures'], [1])
        self.assertTrue(self.runtime.image(s['id'], 1).startswith(b'\x89PNG'))


if __name__ == '__main__': unittest.main(verbosity=2)
