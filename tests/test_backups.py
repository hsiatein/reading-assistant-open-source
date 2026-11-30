import asyncio
from contextlib import closing
import io
import json
from pathlib import Path
import sqlite3
import tarfile
import tempfile
import unittest
from unittest.mock import patch

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app.backups import Backups, BackupSettings, DAY, RETRY, install_backups, verify_archive


class BackupTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.base = Path(self.temp.name)
        self.data = self.base / 'data'
        self.data.mkdir()
        self.db = sqlite3.connect(self.data / 'reader.sqlite3')
        self.db.execute('PRAGMA journal_mode=WAL')
        self.db.execute('CREATE TABLE notes(text TEXT)')
        self.db.execute('INSERT INTO notes VALUES (?)', ('仍在 WAL 中的纸条',))
        self.db.commit()
        self.registry = self.base / 'books.json'
        self.registry.write_text('[{"id":"test-book"}]')
        self.service = Backups(self.data, self.registry)

    def tearDown(self):
        self.db.close()
        self.temp.cleanup()

    def file(self, name, content=b'fixture'):
        path = self.data / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
        return path

    def test_online_snapshot_restores_wal_data_media_config_and_codex_without_caches(self):
        for name in ('uploads/image.png', 'artifacts/clip.mp4', 'ui-fonts/test.otf',
                     'ai-providers.json', 'ai-providers-draft.json', 'codex/auth.json',
                     'codex/config.toml', 'codex/sessions/session.jsonl'):
            self.file(name)
        with closing(sqlite3.connect(self.data / 'codex/state_5.sqlite')) as connection:
            connection.execute('CREATE TABLE threads(id TEXT)')
        for name in ('speech/audio.wav', 'formula-ocr.sqlite3', 'context.sqlite3',
                     'backups/manual/reader.sqlite3', 'old-deploy.tar.gz', 'codex/logs_2.sqlite'):
            self.file(name)
        self.service.save_settings(BackupSettings(retain=3))
        result = self.service.create_archive()
        path = self.service.root / result['name']
        manifest = verify_archive(path)
        files = manifest['files']
        self.assertIn('data/codex/state_5.sqlite', files)
        self.assertIn('data/codex/sessions/session.jsonl', files)
        self.assertIn('data/ai-providers-draft.json', files)
        self.assertIn('data/backup-settings.json', files)
        self.assertIn('data/artifacts/clip.mp4', files)
        self.assertIn('config/books.json', files)
        self.assertNotIn('data/speech/audio.wav', files)
        self.assertNotIn('data/codex/logs_2.sqlite', files)
        self.assertFalse(any(name.endswith(('-wal', '-shm')) for name in files))
        restored = self.base / 'restored.sqlite3'
        with tarfile.open(path) as archive:
            restored.write_bytes(archive.extractfile('data/reader.sqlite3').read())
            self.assertEqual(archive.extractfile('data/uploads/image.png').read(), b'fixture')
        with closing(sqlite3.connect(restored)) as connection:
            self.assertEqual(connection.execute('SELECT text FROM notes').fetchone()[0], '仍在 WAL 中的纸条')
            self.assertEqual(connection.execute('PRAGMA quick_check').fetchone()[0], 'ok')
        status = self.service.status()
        self.assertEqual(status['count'], 1)
        self.assertEqual(status['total_bytes'], path.stat().st_size)
        self.assertEqual(status['next_backup'], result['created'] + DAY)

    def test_retention_prunes_oldest_verified_archives_only_after_success(self):
        self.service.settings = BackupSettings(retain=2)
        unrelated = self.service.root / 'manual.tar.gz'
        unrelated.write_bytes(b'keep')
        partial = self.service.root / '.reader-unfinished.partial'
        partial.write_bytes(b'keep')
        names = []
        for now in (1700000000, 1700000100, 1700000200):
            with patch('app.backups.time.time', return_value=now):
                names.append(self.service.create_archive()['name'])
        self.assertEqual([row['name'] for row in self.service.archives()], names[1:])
        self.assertTrue(unrelated.exists())
        self.assertTrue(partial.exists())
        self.service.settings = BackupSettings(retain=1)
        with patch('app.backups.verify_archive', side_effect=ValueError('broken')):
            with self.assertRaises(ValueError):
                self.service.create_archive()
        self.assertEqual([row['name'] for row in self.service.archives()], names[1:])
        self.assertEqual(len(list(self.service.root.glob('.work-*'))), 0)
        self.assertEqual(list(self.service.root.glob('*.partial')), [partial])

    def test_settings_and_schedule_survive_recreation_and_disabled_has_no_due_time(self):
        self.service.save_settings(BackupSettings(enabled=False, retain=8))
        restarted = Backups(self.data, self.registry)
        self.assertEqual(restarted.status()['retain'], 8)
        self.assertIsNone(restarted.next_due([]))
        restarted.settings.enabled = True
        restarted.state = {'last_attempt': 10000, 'error': 'failed'}
        self.assertEqual(restarted.next_due([]), 10000 + RETRY)

    def test_verifier_rejects_altered_content(self):
        result = self.service.create_archive()
        path = self.service.root / result['name']
        bad = self.base / 'broken.tar.gz'
        with tarfile.open(path) as src, tarfile.open(bad, 'w:gz') as dest:
            for member in src:
                content = src.extractfile(member).read()
                if member.name == 'config/books.json':
                    content = b'x' * len(content)
                dest.addfile(member, io.BytesIO(content))
        with self.assertRaises(ValueError):
            verify_archive(bad)

    def test_endpoints_protect_mutations_validate_retention_and_do_not_expose_archives(self):
        app = FastAPI()
        def protect(request):
            if request.headers.get('X-Book-Assistant') != '1':
                raise HTTPException(403)
        install_backups(app, self.service, protect)
        with TestClient(app) as client:
            self.assertEqual(client.post('/_assist/backups/run').status_code, 403)
            response = client.get('/_assist/backups')
            self.assertEqual(response.headers['cache-control'], 'no-store')
            self.assertEqual(response.json()['retain'], 100)
            for retain in (0, 1001, '100', 1.5, True):
                self.assertEqual(client.post('/_assist/backups/settings', json={'retain': retain},
                    headers={'X-Book-Assistant': '1'}).status_code, 422)
            response = client.post('/_assist/backups/settings', json={'enabled': False, 'retain': 17},
                                  headers={'X-Book-Assistant': '1'})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()['retain'], 17)
            self.assertEqual(client.get('/_assist/backups/reader.sqlite3').status_code, 404)

    def test_scheduler_catches_up_without_browser_and_shutdown_waits_for_job(self):
        async def check():
            await self.service.start()
            for _ in range(200):
                if self.service.job:
                    break
                await asyncio.sleep(.01)
            self.assertIsNotNone(self.service.job)
            await self.service.close()
            self.assertFalse(self.service.running)
            status = self.service.status()
            self.assertEqual(status['count'], 1)
            self.assertFalse(status['error'])
            restarted = Backups(self.data, self.registry)
            self.assertEqual(restarted.state['last_success'], status['latest']['created'])
            await restarted.start()
            await asyncio.sleep(.05)
            self.assertIsNone(restarted.job)
            await restarted.close()
        asyncio.run(check())

    def test_simultaneous_requests_share_one_job_and_failure_does_not_remove_backups(self):
        async def check():
            self.service.trigger()
            with self.assertRaises(HTTPException) as caught:
                self.service.trigger()
            self.assertEqual(caught.exception.status_code, 409)
            await self.service.job
            with patch.object(self.service, 'create_archive', side_effect=OSError('disk full')):
                with self.assertLogs('app.backups', level='ERROR'):
                    self.service.trigger()
                    await self.service.job
            self.assertEqual(len(self.service.archives()), 1)
            self.assertTrue(self.service.state['error'])
        asyncio.run(check())


if __name__ == '__main__':
    unittest.main()
