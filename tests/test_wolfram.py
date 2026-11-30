import asyncio
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from PIL import Image

from app.store import Store
from app.wolfram import Wolfram, install_wolfram


def png():
    out = io.BytesIO(); Image.new('RGB', (40, 40), 'white').save(out, 'PNG'); return out.getvalue()


class WolframTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.root = Path(self.tmp.name)
        self.service = Wolfram(self.root); self.key = 'a' * 32
        self.state = {'id': self.key, 'state': 'finished', 'revision': 2, 'output': '-Cos[x]',
                      'latex': [r'-\cos(x)'], 'figures': [1], 'locals': [], 'detail': ''}

    def tearDown(self): self.tmp.cleanup()

    async def asyncTearDown(self): await self.service.close()

    async def test_backend_saves_completed_run_after_client_leaves(self):
        self.service.runner.request = AsyncMock(side_effect=[{'id': self.key, 'state': 'running'}, {**self.state, 'figures': []}])
        with patch.dict(os.environ, {'WOLFRAM_RUNNER_URL': 'http://wolfram.test'}):
            await self.service.start({'code': 'Integrate[Sin[x], x]'})
        for _ in range(40):
            if self.service.saved(self.key): break
            await asyncio.sleep(.05)
        self.assertEqual(self.service.saved(self.key)['output'], '-Cos[x]')

    async def test_result_and_image_survive_worker_unavailability(self):
        self.service.runner.request = AsyncMock(side_effect=[self.state, png()])
        state = await self.service.state(self.key)
        self.assertIn('$$', state['formula_html'])
        self.assertTrue((self.root / 'wolfram' / self.key / '1.png').is_file())
        self.service.runner.request = AsyncMock(side_effect=AssertionError('must use saved result'))
        self.assertEqual(await self.service.state(self.key), state)

    async def test_dangerous_tex_is_escaped_and_ids_are_validated(self):
        self.service.runner.request = AsyncMock(return_value={**self.state, 'figures': [], 'latex': [r'\href{javascript:alert(1)}{x}']})
        state = await self.service.state(self.key)
        self.assertIn('<code>', state['formula_html'])
        with self.assertRaises(HTTPException): self.service.saved('../bad')

    async def test_cancel_stops_the_real_worker_session(self):
        self.service.start = AsyncMock(return_value={'id': self.key, 'state': 'running'})
        self.service.runner.request = AsyncMock(return_value={})
        task = asyncio.create_task(self.service.evaluate({'code': 'Pause[30]'}))
        await asyncio.sleep(.02); task.cancel()
        with self.assertRaises(asyncio.CancelledError): await task
        self.service.runner.request.assert_awaited_once_with('POST', '/sessions/' + self.key + '/command', {'action': 'stop'})

    async def test_ai_figures_attach_to_and_persist_with_message(self):
        from app.wolfram import Calculation
        directory = self.service.directory(self.key); directory.mkdir(); (directory / '1.png').write_bytes(png())
        self.service.evaluate = AsyncMock(return_value=(Calculation(code='Plot[Sin[x],{x,0,1}]'), self.state))
        store = Store(self.root / 'test.sqlite3')
        try:
            row = store.create('reader', 'sample', 'index.html', 'test'); message = store.message(row['id'], 'assistant', '')
            emit = AsyncMock()
            result = await self.service.tool({}, store=store, owner='reader', conversation=row['id'], message=message, emit=emit)
            self.assertTrue(result['success']); self.assertEqual(result['contentItems'][1]['type'], 'inputImage')
            ids = store.history(row['id'])[0]['images']; self.assertEqual(len(ids), 1)
            self.assertEqual(Path(store.image(ids[0], 'reader')).read_bytes(), png())
            emit.assert_awaited_once_with('images', {'ids': ids})
        finally: store.db.close()

    async def test_route_marker_debug_rejection_and_optional_status(self):
        app = FastAPI()
        def protect(request):
            if request.headers.get('x-book-assistant') != '1': raise HTTPException(403)
        install_wolfram(app, self.service, protect)
        with TestClient(app) as client, patch.dict(os.environ, {'WOLFRAM_RUNNER_URL': ''}):
            self.assertFalse(client.get('/_assist/wolfram/status').json()['ready'])
            self.assertEqual(client.post('/_assist/wolfram/sessions', json={'code': '2+2'}).status_code, 403)
            self.assertEqual(client.post('/_assist/wolfram/sessions', headers={'X-Book-Assistant': '1'}, json={'code': '2+2', 'mode': 'debug'}).status_code, 422)


if __name__ == '__main__': unittest.main()
