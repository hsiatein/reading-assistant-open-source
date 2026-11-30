import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app.reader_profile import Profile, ReaderProfile, install_reader_profile
from app.store import Store


class ProfileTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.store = Store(Path(self.temp.name) / 'reader.sqlite3')
        self.profile = ReaderProfile(self.store, 'reader')
        app = FastAPI()
        def protect(request):
            if request.headers.get('X-Book-Assistant') != '1':
                raise HTTPException(403)
        install_reader_profile(app, self.profile, protect)
        self.client = TestClient(app)
        self.headers = {'X-Book-Assistant': '1'}

    def tearDown(self):
        self.client.close(); self.store.db.close(); self.temp.cleanup()

    def test_name_is_shared_persistent_clearable_and_separate_from_achievement_counts(self):
        before = self.store.db.total_changes
        response = self.client.get('/_assist/profile')
        self.assertEqual(response.json(), {'username': '', 'revision': 0})
        self.assertEqual(response.headers['cache-control'], 'no-store')
        self.assertEqual(self.store.db.total_changes, before)
        result = self.client.post('/_assist/profile', json={'username': '  小羽  ', 'revision': 0}, headers=self.headers)
        self.assertEqual(result.json(), {'username': '小羽', 'revision': 1})
        self.assertEqual(ReaderProfile(self.store, 'reader').read(), result.json())
        self.assertIn('小羽', self.profile.instructions())
        self.assertEqual(ReaderProfile(self.store, 'other').read()['username'], '')
        self.profile.save(Profile(username='', revision=1))
        self.assertEqual(self.profile.instructions(), '')

    def test_protection_validation_and_stale_tabs_do_not_overwrite_name(self):
        self.assertEqual(self.client.post('/_assist/profile', json={'username': '小羽'}).status_code, 403)
        for name in ['a' * 25, '<script>', 'hello\nworld', 'a\u202eb']:
            result = self.client.post('/_assist/profile', json={'username': name}, headers=self.headers)
            self.assertEqual(result.status_code, 422)
        self.profile.save(Profile(username='阿青'))
        result = self.client.post('/_assist/profile', json={'username': '旧标签页', 'revision': 0}, headers=self.headers)
        self.assertEqual(result.status_code, 409)
        self.assertEqual(self.profile.read()['username'], '阿青')

    def test_assets_are_whitelisted(self):
        self.assertEqual(self.client.get('/_assist/assets/reader-profile.js').status_code, 200)
        self.assertEqual(self.client.get('/_assist/assets/reader-profile.css').status_code, 200)
        self.assertEqual(self.client.get('/_assist/assets/reader-profile.py').status_code, 404)


if __name__ == '__main__':
    unittest.main()
