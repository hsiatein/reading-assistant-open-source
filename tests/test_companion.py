import asyncio
import json
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock

import httpx
from fastapi import FastAPI, HTTPException

from app.companion import Companion, Event, Settings, LABELS, install_companion
from app.store import Store
from app.reader_profile import Profile


class FakeCodex:
    def __init__(self):
        self.subscribers = {}
        self.calls = []
        self.fail = False
        self.block = None

    async def call(self, method, params, **kwargs):
        self.calls.append((method, params))
        if self.fail:
            raise RuntimeError('private diagnostics must not reach a reader')
        if method == 'thread/start':
            return {'thread': {'id': 'test-thread'}}
        if method == 'turn/start':
            if self.block:
                await self.block.wait()
            queue = self.subscribers[params['threadId']]
            text = json.dumps({'lines': ['静静读上一小段，也可以有新的发现。', '按自己的节奏来，愿你读得有所收获。', '给思考留一点空间，慢慢读就很好呢。']})
            queue.put_nowait({'method': 'item/completed', 'params': {'item': {'id': 'answer', 'type': 'agentMessage', 'phase': 'final_answer', 'text': text}}})
            queue.put_nowait({'method': 'turn/completed', 'params': {'turn': {'status': 'completed'}}})
            return {'turn': {'id': 'test-turn'}}
        return {}


class CompanionTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.store = Store(Path(self.temp.name)/'reader.sqlite3')
        self.codex = FakeCodex()
        self.speech = Mock()
        self.speech.prepare = AsyncMock(return_value={'items': [{'state': 'ready', 'url': '/cached.wav'}]})
        self.books = {'sample': {'id': 'sample', 'title': '一本测试书'}}
        self.service = Companion(self.store, 'reader', self.books, self.codex, self.speech)
        self.service.random = lambda: 0
        self.body = Event(kind='reading', event_id='first', book='sample', chapter='ch.html', section='本节标题')

    async def asyncTearDown(self):
        await self.service.close()
        self.store.db.close()
        self.temp.cleanup()

    async def done(self, notice):
        await asyncio.gather(*self.service.tasks)
        await asyncio.sleep(0)
        return self.service.describe(notice['id'])

    async def test_settings_preview_works_without_registered_books(self):
        app = FastAPI()
        install_companion(app, self.service, lambda request: None)
        self.service.books = {}
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
            body = {'kind': 'reading', 'event_id': 'settings-preview', 'book': '', 'chapter': 'index.html'}
            response = await client.post('/_assist/companion/preview', json=body)
            self.assertEqual(response.status_code, 200)
            notice = await self.done(response.json())
            self.assertTrue(notice['preview'])
            self.assertEqual(notice['state'], 'ready')
            self.assertEqual((await client.post('/_assist/companion/event', json=body)).status_code, 422)
            self.assertEqual(self.store.db.execute('SELECT count(*) FROM companion_seen').fetchone()[0], 0)

    def clear_cooldown(self):
        with self.store.db:
            self.store.db.execute('DELETE FROM companion_meta')

    async def test_each_disabled_trigger_and_master_switch_prevent_generation(self):
        for kind in LABELS:
            prefs = Settings()
            setattr(prefs.triggers, kind, False)
            self.service.save_settings(prefs)
            self.assertEqual(self.service.event(self.body.model_copy(update={'kind': kind}))['reason'], 'disabled')
        self.service.save_settings(Settings(enabled=False))
        self.assertEqual(self.service.event(self.body)['reason'], 'disabled')
        self.assertEqual(self.codex.calls, [])
        reopened = Companion(self.store, 'reader', self.books, self.codex, self.speech)
        self.assertFalse(reopened.settings()['enabled'])

    async def test_luna_isolated_no_tools_short_output_and_reusable_variants(self):
        texts = []
        for index in range(4):
            self.clear_cooldown()
            notice = self.service.event(self.body.model_copy(update={'event_id': str(index)}))
            result = await self.done(notice)
            texts.append(result['text'])
            self.assertEqual(result['source'], 'luna' if index == 0 else 'cache')
        self.assertEqual(len(set(texts[:3])), 3)
        self.assertEqual(texts[0], texts[3])
        starts = [params for method, params in self.codex.calls if method == 'thread/start']
        self.assertEqual(len(starts), 1)
        self.assertEqual(starts[0]['model'], 'gpt-5.6-luna')
        self.assertTrue(starts[0]['ephemeral'])
        self.assertFalse(starts[0]['config']['features.shell_tool'])
        self.assertEqual(self.codex.subscribers, {})

    async def test_cooldown_and_event_dedup_survive_service_restart(self):
        first = await self.done(self.service.event(self.body))
        self.assertEqual(first['state'], 'ready')
        reopened = Companion(self.store, 'reader', self.books, self.codex, self.speech)
        reopened.random = lambda: 0
        self.assertEqual(reopened.event(self.body.model_copy(update={'event_id': 'another-tab'}))['reason'], 'cooldown')
        self.clear_cooldown()
        self.assertEqual(reopened.event(self.body)['reason'], 'duplicate')

    async def test_probability_draw_cannot_be_retried_with_same_event(self):
        self.service.random = lambda: .99
        self.assertEqual(self.service.event(self.body)['reason'], 'chance')
        self.service.random = lambda: 0
        self.assertEqual(self.service.event(self.body)['reason'], 'duplicate')
        self.assertEqual(self.codex.calls, [])

    async def test_failure_uses_labelled_preset_without_expensive_model_retry(self):
        self.codex.fail = True
        result = await self.done(self.service.event(self.body))
        self.assertEqual(result['source'], 'preset')
        self.assertNotIn('private', result['text'])
        self.assertEqual(len(self.codex.calls), 1)

    async def test_audio_is_background_and_disabling_cancels_pending_audio(self):
        result = await self.done(self.service.event(self.body))
        await self.service.audio(result['id'])
        args = self.speech.prepare.call_args
        self.assertTrue(args.kwargs['background'])
        self.assertEqual(args.args[0].texts, [result['text']])
        self.service.save_settings(Settings(enabled=False))
        self.assertEqual(self.service.describe(result['id'])['state'], 'cancelled')
        with self.assertRaises(HTTPException):
            await self.service.audio(result['id'])
        self.speech.release.assert_called_with('companion-'+result['id'], 1)

    async def test_pending_generation_cancelled_on_disable_and_preview_is_explicit(self):
        self.codex.block = asyncio.Event()
        result = self.service.event(self.body)
        await asyncio.sleep(0)
        self.service.save_settings(Settings(enabled=False))
        await asyncio.gather(*self.service.tasks, return_exceptions=True)
        await asyncio.sleep(0)
        self.assertEqual(self.service.describe(result['id'])['state'], 'cancelled')
        self.assertEqual(self.codex.subscribers, {})
        self.codex.block = None
        result = await self.done(self.service.event(self.body, preview=True))
        self.assertTrue(result['preview'])
        self.assertEqual(result['state'], 'ready')

    async def test_routes_validate_and_protect_mutations(self):
        app = FastAPI()
        def protect(request):
            if request.headers.get('X-Book-Assistant') != '1':
                raise HTTPException(403)
        install_companion(app, self.service, protect)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://reader.test') as client:
            response = await client.get('/_assist/companion/settings')
            self.assertEqual(set(response.json()['triggers']), set(LABELS))
            self.assertEqual((await client.post('/_assist/companion/event', json=self.body.model_dump())).status_code, 403)
            headers = {'X-Book-Assistant': '1'}
            self.assertEqual((await client.post('/_assist/companion/settings', headers=headers, json={'volume': 999})).status_code, 422)
            self.assertEqual((await client.post('/_assist/companion/event', headers=headers, json={**self.body.model_dump(), 'kind': 'invented'})).status_code, 422)
            self.assertEqual((await client.post('/_assist/companion/event', headers=headers, json={**self.body.model_dump(), 'book': 'missing'})).status_code, 404)
            self.assertEqual((await client.post('/_assist/companion/event', headers=headers, json={**self.body.model_dump(), 'chapter': '../private'})).status_code, 400)

    async def test_name_is_prompt_data_separates_cached_lines_and_rejects_old_audio(self):
        old = await self.done(self.service.event(self.body))
        self.clear_cooldown()
        self.service.profile.save(Profile(username='小羽'))
        result = await self.done(self.service.event(self.body.model_copy(update={'event_id': 'named'})))
        self.assertNotEqual(result['source'], 'cache')
        turn = [p for method,p in self.codex.calls if method == 'turn/start'][-1]
        self.assertEqual(json.loads(turn['input'][0]['text'])['event_data']['username'], '小羽')
        with self.assertRaises(HTTPException):
            await self.service.audio(old['id'])
        self.service.profile.save(Profile(username='阿青',revision=1))
        with self.assertRaises(HTTPException):
            await self.service.audio(result['id'])
        self.clear_cooldown(); self.codex.fail = True
        fallback = await self.done(self.service.event(self.body.model_copy(update={'event_id': 'fallback'})))
        self.assertTrue(fallback['text'].startswith('阿青，'))


if __name__ == '__main__':
    unittest.main()
