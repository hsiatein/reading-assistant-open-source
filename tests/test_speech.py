import asyncio
import hashlib
import io
import json
from pathlib import Path
import struct
import tempfile
import unittest
import wave

import httpx
from fastapi import FastAPI, HTTPException
from app.speech import Prepare, SpeechService, install_speech


def wav_bytes():
    out = io.BytesIO()
    with wave.open(out,'wb') as audio:
        audio.setnchannels(1); audio.setsampwidth(2); audio.setframerate(32000)
        audio.writeframes(struct.pack('<h',1200)*16000)
    return out.getvalue()


class SpeechTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.profile = 'a'*64
        self.calls = []; self.online = True; self.gate = None; self.corrupt = False
        self.service = SpeechService(self.temp.name, 'http://voice.test')
        async def transport(request):
            if request.url.path == '/status':
                if not self.online: raise httpx.ConnectError('offline',request=request)
                return httpx.Response(200,json={'profile':self.profile,'ready':True})
            body = json.loads(request.content); self.calls.append(body['text'])
            if self.gate: await self.gate.wait()
            if not self.online: raise httpx.ConnectError('offline',request=request)
            data = wav_bytes() if not self.corrupt else b'bad wav'
            return httpx.Response(200,content=data,headers={'X-Voice-Profile':body['profile'],
                                  'X-Audio-SHA256':hashlib.sha256(data).hexdigest()})
        self.service.client = httpx.AsyncClient(transport=httpx.MockTransport(transport))
        self.service.worker = asyncio.create_task(self.service.work())

    async def asyncTearDown(self):
        await self.service.close(); self.temp.cleanup()

    async def prepare(self, texts, sequence=0, session='session-one'):
        return await self.service.prepare(Prepare(session=session,sequence=sequence,texts=texts))

    async def until(self, predicate):
        for _ in range(200):
            if predicate(): return
            await asyncio.sleep(.01)
        self.fail('Queue did not reach expected state')

    async def test_prefetch_deduplicates_and_survives_restart_offline(self):
        response = await self.prepare(['第一句。','第二句。','第三句。'])
        await self.until(lambda: all(self.service.cached(item['key']) for item in response['items']))
        self.assertEqual(self.calls,['第一句。','第二句。','第三句。'])
        again = await self.prepare(['第二句。','第三句。'],sequence=1)
        self.assertTrue(all(item['cache_hit'] for item in again['items']))
        self.online = False
        # Recreate the service, retaining only the persistent NAS cache.
        old = self.service; await old.close()
        self.service = SpeechService(self.temp.name,'http://offline.test')
        async def offline(request): raise httpx.ConnectError('offline',request=request)
        self.service.client = httpx.AsyncClient(transport=httpx.MockTransport(offline))
        result = await self.prepare(['第二句。'])
        self.assertEqual(result['items'][0]['state'],'ready')
        self.assertEqual(len(self.calls),3)

    async def test_foreground_overtakes_prefetch_and_pause_cancels_queued_work(self):
        self.gate = asyncio.Event()
        await self.prepare(['当前句。','旧预取一。','旧预取二。'])
        await self.until(lambda: len(self.calls)==1)
        await self.prepare(['另一个窗口当前句。'],session='session-two')
        self.service.release('session-one',1)
        self.gate.set()
        await self.until(lambda: len(self.calls)==2)
        self.assertEqual(self.calls,['当前句。','另一个窗口当前句。'])
        await asyncio.sleep(.03); self.assertEqual(len(self.calls),2)
        with self.assertRaises(HTTPException) as error: await self.prepare(['过期请求。'],sequence=0)
        self.assertEqual(error.exception.status_code,409)

    async def test_foreground_promotion_without_canceling_other_session(self):
        self.gate = asyncio.Event()
        await self.prepare(['第一窗口。','背景句。'])
        await self.until(lambda: len(self.calls)==1)
        await self.prepare(['第二窗口。'],session='session-two')
        self.gate.set()
        await self.until(lambda: len(self.calls)==3)
        self.assertEqual(self.calls,['第一窗口。','第二窗口。','背景句。'])

    async def test_profile_and_text_are_part_of_cache_identity(self):
        first = await self.prepare(['同一句话。'])
        await self.until(lambda: self.service.cached(first['items'][0]['key']))
        self.profile = 'b'*64; self.service.checked = 0
        changed = await self.prepare(['同一句话。'],1)
        self.assertNotEqual(first['items'][0]['key'], changed['items'][0]['key'])
        self.assertEqual(changed['items'][0]['state'],'queued')

    async def test_companion_waits_behind_narration_and_its_prefetch(self):
        self.gate = asyncio.Event()
        await self.prepare(['正在朗读。'])
        await self.until(lambda: len(self.calls)==1)
        await self.service.prepare(Prepare(session='companion-one',sequence=0,texts=['陪读鼓励。']),background=True)
        await self.prepare(['下一句正文。','后续预取。'],session='session-two')
        self.gate.set()
        await self.until(lambda: len(self.calls)==4)
        self.assertEqual(self.calls,['正在朗读。','下一句正文。','后续预取。','陪读鼓励。'])

    async def test_corrupt_audio_is_not_committed_and_can_retry(self):
        self.corrupt = True
        result = await self.prepare(['重新生成。']); key = result['items'][0]['key']
        await self.until(lambda: self.service.describe(key)['state']=='error')
        self.assertFalse((Path(self.temp.name)/(key+'.wav')).exists())
        self.corrupt = False; await self.prepare(['重新生成。'],1)
        await self.until(lambda: self.service.cached(key))
        # A modified cache file cannot be returned as successful audio.
        (Path(self.temp.name)/(key+'.wav')).write_bytes(b'broken')
        self.assertIsNone(self.service.cached(key))
        self.assertEqual(self.service.describe(key)['state'],'error')
        await self.prepare(['重新生成。'],2)
        await self.until(lambda: self.service.cached(key))
        self.assertEqual(len(self.calls),3)

    async def test_limit_does_not_silently_truncate(self):
        with self.assertRaises(HTTPException): await self.prepare(['字'*501])
        self.assertFalse(self.calls)

    async def test_same_origin_protection_and_range_playback(self):
        app = FastAPI()
        def protect(request):
            if request.headers.get('X-Book-Assistant')!='1': raise HTTPException(403)
        install_speech(app,self.service,protect)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://reader.test') as client:
            body = {'session':'session-one','sequence':0,'texts':['完整一句。']}
            self.assertEqual((await client.post('/_assist/speech/prepare',json=body)).status_code,403)
            response = await client.post('/_assist/speech/prepare',json=body,headers={'X-Book-Assistant':'1'})
            key = response.json()['items'][0]['key']
            await self.until(lambda: self.service.cached(key))
            media = await client.get('/_assist/speech/audio/'+key+'.wav',headers={'Range':'bytes=0-43'})
            self.assertEqual(media.status_code,206); self.assertEqual(media.content,wav_bytes()[:44])
            self.assertIn('immutable',media.headers['cache-control'])
            self.assertEqual((await client.get('/_assist/speech/audio/not-a-key.wav')).status_code,404)
