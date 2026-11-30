import json
from pathlib import Path
import shutil
import sys
import tempfile
import time
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'renderer'))
from typst_intelligence import analyze, position, source_position


class PositionTests(unittest.TestCase):
    def test_emoji_and_chinese_coordinates_round_trip(self):
        text = '中文😀 #let x = 1'
        self.assertEqual(position(text, 1, 4), {'line': 0, 'character': 5})
        self.assertEqual(source_position(text, {'line': 0, 'character': 5}), {'line': 1, 'column': 4})


@unittest.skipUnless(shutil.which('tinymist'), 'Tinymist container required')
class LanguageTests(unittest.TestCase):
    def query(self, kind, code, line=1, column=None):
        if column is None:
            column = len(code.split('\n')[line-1])
        with tempfile.TemporaryDirectory() as folder:
            start = time.monotonic()
            result = analyze(Path(folder), {'kind': kind, 'code': code, 'line': line, 'column': column})
            print(kind, round(time.monotonic()-start, 3), json.dumps(result, ensure_ascii=False)[:600], flush=True)
            return result

    def test_builtin_and_local_completion(self):
        self.assertIn('table', [i['label'] for i in self.query('complete', '#tab')['items']])
        self.assertIn('radius', [i['label'] for i in self.query('complete', '#let radius = 3\n#rad', 2)['items']])

    def test_math_completion(self):
        result = self.query('complete', '$ alp $', column=5)
        self.assertTrue(any('alpha' in i['label'] for i in result['items']), result)

    def test_hover_signature_and_definition(self):
        self.assertTrue(self.query('hover', '#table()', column=3)['info'])
        self.assertTrue(self.query('signature', '#rgb(10, 20, 30)', column=8)['signatures'])
        result = self.query('definition', '#let radius = 3\n#radius', 2, 4)
        self.assertEqual(result['targets'][0]['line'], 1)

    def test_diagnostics_and_valid_empty_result(self):
        self.assertTrue(self.query('diagnostics', '#undefined-value')['diagnostics'])
        self.assertFalse(self.query('diagnostics', '= Hello\n$ x^2 $')['diagnostics'])

    def test_files_outside_root_cannot_be_read(self):
        for code in ('#read("/etc/passwd")', '#read("../request.json")'):
            self.assertTrue(self.query('diagnostics', code)['diagnostics'])


if __name__ == '__main__':
    unittest.main(verbosity=2)
