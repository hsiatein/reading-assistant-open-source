import json,tempfile,unittest
from pathlib import Path
from tools.package_release import collect

class ReleaseTests(unittest.TestCase):
    def test_runtime_files_are_excluded_and_detected_values_are_not_printed(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);(root/'app').mkdir();(root/'.state').mkdir();(root/'.state'/'private.json').write_text('private')
            manifest=root/'release-files.json';manifest.write_text(json.dumps(['app/main.py']))
            code=root/'app/main.py';code.write_text('print("safe")')
            self.assertEqual([name for name,_ in collect(root)],['app/main.py'])
            secret='sk-'+'x'*40;code.write_text(secret)
            with self.assertRaises(ValueError) as error:collect(root)
            self.assertNotIn(secret,str(error.exception));self.assertIn('credential',str(error.exception))
            manifest.write_text(json.dumps(['.state/private.json']))
            with self.assertRaises(ValueError):collect(root)
    def test_local_profile_cannot_be_added_to_source_manifest(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);(root/'voice').mkdir();(root/'voice/profile.json').write_text('{}');(root/'release-files.json').write_text(json.dumps(['voice/profile.json']))
            with self.assertRaises(ValueError):collect(root)
