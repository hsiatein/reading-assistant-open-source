"""End-to-end checks against an isolated Rust code service or the assistant proxy."""
import json
import os
import struct
import time
import unittest
import uuid
import urllib.error
import urllib.request


@unittest.skipUnless(os.getenv('RUST_TEST_URL'), 'requires isolated Rust service')
class RustRunnerTests(unittest.TestCase):
    def setUp(self):
        self.keys = []

    def tearDown(self):
        for key in self.keys:
            self.request('/sessions/' + key + '/command', {'action': 'stop'})
        time.sleep(.3)

    def request(self, path, body=None, raw=False):
        request = urllib.request.Request(os.environ['RUST_TEST_URL'].rstrip('/') + path,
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
        deadline = time.monotonic() + seconds
        data = None
        while time.monotonic() < deadline:
            data = self.request('/sessions/' + key)
            if data['state'] == state and (line is None or data['line'] == line) and data['revision'] > revision:
                return data
            if data['state'] in ('error', 'stopped', 'finished', 'expired') and data['state'] != state:
                self.fail(str(data))
            time.sleep(.15)
        self.fail('Rust timeout: ' + str(data))

    def command(self, key, action, **options):
        return self.request('/sessions/' + key + '/command', {'action': action, **options})

    def analyze(self, code, kind, line=None, column=None):
        lines = code.split('\n')
        return self.request('/analysis', {'code': code, 'kind': kind, 'line': line or len(lines),
            'column': len(lines[-1]) if column is None else column})

    def test_01_offline_crates_and_numerics(self):
        code = '''use nalgebra::{Matrix2, Vector2};
use ndarray::array;
use serde::{Serialize, Deserialize};
use rayon::prelude::*;
use num_bigint::BigInt;
use num_rational::BigRational;
use num_integer::Integer;
use num_traits::One;
use rand::SeedableRng;
use rand_distr::Distribution;
use statrs::distribution::{Normal, ContinuousCDF};
#[derive(Serialize, Deserialize)]
struct ResultRow { value: i32 }
fn main() {
    let a = Matrix2::new(3.0, 1.0, 1.0, 2.0);
    let b = Vector2::new(9.0, 8.0);
    let x = a.lu().solve(&b).unwrap();
    assert!((a * x - b).norm() < 1e-10);
    assert_eq!(array![1, 2, 3].sum(), 6);
    let pool = rayon::ThreadPoolBuilder::new().num_threads(4).build().unwrap();
    assert_eq!(pool.broadcast(|ctx| ctx.index()).len(), 4);
    let total: i64 = pool.install(|| (1_i64..=1000).into_par_iter().map(|x| x*x).sum());
    assert_eq!(total, 333833500);
    let mut values = array![1.0_f64, 2.0, 3.0];
    values.par_mapv_inplace(|x| x*x);
    assert_eq!(values.sum(), 14.0);
    let factorial = (1..=100).fold(BigInt::one(), |a, n| a*n);
    assert_eq!(factorial.to_string().len(), 158);
    let rational = BigRational::new(2.into(), 3.into()) + BigRational::new(1.into(), 6.into());
    assert_eq!(rational, BigRational::new(5.into(), 6.into()));
    assert_eq!(48_i64.gcd(&18), 6);
    approx::assert_abs_diff_eq!(Normal::new(0.0, 1.0).unwrap().cdf(0.0), 0.5, epsilon=1e-12);
    let mut rng = rand::rngs::StdRng::seed_from_u64(42);
    let sample: f64 = rand_distr::Normal::new(0.0, 1.0).unwrap().sample(&mut rng);
    assert!(sample.is_finite());
    let json = serde_json::to_string(&ResultRow { value: 42 }).unwrap();
    assert!(regex::Regex::new("42").unwrap().is_match(&json));
    println!("numerics-ok {json}");
}
'''
        self.assertIn('numerics-ok {"value":42}', self.wait(self.start(code), 'finished')['output'])

    def test_02_compile_error_stdin_and_panic(self):
        failed = self.wait(self.start('fn main() { let n: i32 = "wrong"; }'), 'error')
        self.assertIn('mismatched types', failed['output'])
        code = 'fn main() { let mut s = String::new(); std::io::stdin().read_line(&mut s).unwrap(); println!("你好，{}", s.trim()); }'
        self.assertIn('你好，读者', self.wait(self.start(code, stdin='读者\n'), 'finished')['output'])
        self.assertIn('intentional-panic', self.wait(self.start('fn main() { panic!("intentional-panic"); }'), 'error')['output'])

    def test_03_breakpoints_variables_and_next(self):
        code = 'fn main() {\n    let x = 2;\n    let y = 3;\n    let z = x + y;\n    println!("{z}");\n}\n'
        key = self.start(code, breakpoints=[4])
        paused = self.wait(key, 'paused', 4)
        values = {v['name']: v for v in paused['locals']}
        self.assertEqual(values['x']['value'], '2')
        self.assertEqual(values['y']['value'], '3')
        self.command(key, 'next')
        stepped = self.wait(key, 'paused', 5, paused['revision'])
        self.assertEqual({v['name']: v['value'] for v in stepped['locals']}['z'], '5')
        self.command(key, 'continue')
        self.assertIn('5', self.wait(key, 'finished')['output'])

    def test_04_step_into_out_frames_strings_vectors(self):
        code = '''fn twice(a: i32) -> i32 {
    let b = a * 2;
    b
}
fn main() {
    let x = 4;
    let y = twice(x);
    let text = String::from("你好");
    let values = vec![1, 2, 3];
    println!("{y} {text} {values:?}");
}
'''
        key = self.start(code, breakpoints=[7, 10])
        self.wait(key, 'paused', 7)
        self.command(key, 'step')
        inside = self.wait(key, 'paused', 2)
        self.assertEqual({v['name']: v['value'] for v in inside['locals']}['a'], '4')
        self.assertGreaterEqual(len(inside['stack']), 2)
        self.command(key, 'frame', frame=1)
        caller = self.wait(key, 'paused', revision=inside['revision'])
        self.assertEqual({v['name']: v['value'] for v in caller['locals']}['x'], '4')
        self.command(key, 'out')
        self.wait(key, 'paused', revision=caller['revision'])
        self.command(key, 'continue')
        paused = self.wait(key, 'paused', 10)
        values = {v['name']: v for v in paused['locals']}
        self.assertIn('你好', values['text']['value'])
        self.assertIn('3', values['values']['value'])
        self.assertNotIn('[3]', values['values']['value'])
        self.command(key, 'continue')
        self.assertIn('8 你好 [1, 2, 3]', self.wait(key, 'finished')['output'])

    def test_05_debug_entry_and_stdin(self):
        code = 'fn main() {\n    let mut input = String::new();\n    std::io::stdin().read_line(&mut input).unwrap();\n    println!("debug-input: {}", input.trim());\n}\n'
        key = self.start(code, mode='debug', stdin='hello\n')
        paused = self.wait(key, 'paused')
        self.assertIn(paused['line'], (1, 2))
        self.command(key, 'continue')
        self.assertIn('debug-input: hello', self.wait(key, 'finished')['output'])

    def test_06_stop_and_isolation(self):
        code = 'fn main() { println!("loop-start"); loop { std::thread::sleep(std::time::Duration::from_millis(100)); } }'
        key = self.start(code)
        deadline = time.monotonic() + 15
        while 'loop-start' not in self.request('/sessions/' + key)['output'] and time.monotonic() < deadline:
            time.sleep(.1)
        self.command(key, 'stop')
        self.wait(key, 'stopped')
        time.sleep(.3)
        code = '''fn main() {
assert!(std::os::unix::net::UnixStream::connect("/control/rust.sock").is_err());
assert!(std::fs::write("/runner/not-allowed", "x").is_err());
let address = "1.1.1.1:80".parse().unwrap();
assert!(std::net::TcpStream::connect_timeout(&address, std::time::Duration::from_secs(1)).is_err());
println!("isolated-ok");
}'''
        self.assertIn('isolated-ok', self.wait(self.start(code), 'finished')['output'])

    def test_07_plotters_png(self):
        code = '''use plotters::prelude::*;
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let area = BitMapBackend::new("figures/1.png", (320, 180)).into_drawing_area();
    area.fill(&WHITE)?;
    area.draw(&PathElement::new(vec![(10, 170), (160, 40), (310, 10)], RED))?;
    area.present()?;
    Ok(())
}'''
        key = self.start(code)
        self.assertEqual(self.wait(key, 'finished')['figures'], ['1'])
        raw = self.request('/sessions/' + key + '/figures/1', raw=True)
        self.assertEqual(raw[:8], b'\x89PNG\r\n\x1a\n')
        self.assertEqual(struct.unpack('>II', raw[16:24]), (320, 180))

    def test_08_completion_hover_signature_definition_diagnostics(self):
        complete = self.analyze('fn main() {\n    let numbers = vec![1, 2, 3];\n    numbers.pu\n}', 'complete', 3, 14)
        self.assertTrue(any(i['label'].startswith('push') for i in complete.get('items', [])), complete)
        code = 'fn twice(n: i32) -> i32 { n * 2 }\nfn main() { let result = twice(4); }'
        self.assertTrue(self.analyze(code, 'hover', 2, 17).get('info'))
        self.assertEqual(self.analyze(code, 'definition', 2, 26)['targets'][0]['line'], 1)
        signature = self.analyze('fn twice(n: i32) -> i32 { n * 2 }\nfn main() { twice( }', 'signature', 2, 18)
        self.assertTrue(signature.get('signatures'), signature)
        bad = self.analyze('fn main() {\n    let x: i32 = "wrong";\n}', 'diagnostics')
        self.assertTrue(any(d['line'] == 2 and 'mismatched' in d['message'] for d in bad['diagnostics']))

    def test_09_analysis_does_not_execute_code(self):
        code = 'fn main() { std::fs::write("/tmp/rust-analysis-must-not-execute", "bad").unwrap(); }'
        self.analyze(code, 'diagnostics')
        code = 'fn main() { assert!(!std::path::Path::new("/tmp/rust-analysis-must-not-execute").exists()); println!("not-executed"); }'
        self.assertIn('not-executed', self.wait(self.start(code), 'finished')['output'])

    def test_10_invalid_breakpoint(self):
        with self.assertRaises(urllib.error.HTTPError) as failed:
            self.start('fn main() {}', breakpoints=[99])
        self.assertEqual(failed.exception.code, 400)

    def test_11_macro_breakpoints_stop_once_per_iteration(self):
        key = self.start('fn main() {\n    for i in 0..3 {\n        println!("iteration {i}");\n    }\n}', breakpoints=[3])
        revision = -1
        for i in range(3):
            paused = self.wait(key, 'paused', 3, revision)
            self.assertEqual({v['name']: v['value'] for v in paused['locals']}['i'], str(i))
            revision = paused['revision']
            self.command(key, 'continue')
        self.assertIn('iteration 2', self.wait(key, 'finished')['output'])

    def test_12_notebook_preloaded_math_and_persistent_variables(self):
        key=uuid.uuid4().hex
        def execute(code):
            request_id=uuid.uuid4().hex
            row=self.request('/notebooks/'+key+'/execute', {'request_id':request_id,'code':code,'timeout':180})
            deadline=time.monotonic()+185
            while row['status']=='running' and time.monotonic()<deadline:
                time.sleep(.25)
                row=self.request('/notebooks/'+key+'/runs/'+request_id)
            self.assertEqual(row['status'],'finished',row)
            return json.dumps(row['outputs'])
        try:
            output=execute('''use rayon::prelude::*;
use num_bigint::BigInt;
use num_traits::One;
use statrs::distribution::{Normal, ContinuousCDF};
let answer: i64 = (1_i64..=1000).into_par_iter().map(|x| x*x).sum();
let factorial = (1..=100).fold(BigInt::one(), |a,n| a*n);
let mut array = ndarray::array![1.0_f64, 2.0, 3.0];
array.par_mapv_inplace(|x| x*x);
assert_eq!(array.sum(),14.0);
assert_eq!(factorial.to_string().len(),158);
approx::assert_abs_diff_eq!(Normal::new(0.0,1.0).unwrap().cdf(0.0),0.5,epsilon=1e-12);
println!("math-ready {}",answer);
''')
            self.assertIn('math-ready 333833500',output)
            self.assertIn('333833501',execute('println!("{}",answer+1);'))
        finally:self.request('/notebooks/'+key+'/close',{})


if __name__ == '__main__':
    unittest.main()
