import asyncio
import io
import unittest
import wave

import httpx
from fastapi import FastAPI, HTTPException
from app.voice_input import MAX_BYTES, VoiceInput, install_voice_input


def wav(seconds=.5, rate=16000):
    out=io.BytesIO()
    with wave.open(out,'wb') as audio:
        audio.setnchannels(1);audio.setsampwidth(2);audio.setframerate(rate)
        audio.writeframes(b'\x00\x01'*int(rate*seconds))
    return out.getvalue()


class VoiceTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.calls=[];self.reply=200;self.complete=True
        async def upstream(request):
            self.calls.append(request)
            if request.url.path=='/healthz':return httpx.Response(200,json={'ready':True,'model':'Qwen','device':'cuda'})
            if self.reply!=200:return httpx.Response(self.reply,text='private upstream debug')
            return httpx.Response(200,json={'text':'小祥，这一段是什么意思？','complete':self.complete,'duration':.5})
        self.service=VoiceInput('http://pc.test',httpx.MockTransport(upstream))

    async def test_transcription_is_fixed_local_upstream_without_browser_credentials(self):
        self.assertTrue((await self.service.status())['ready'])
        result=await self.service.transcribe(wav())
        self.assertEqual(result,{'text':'小祥，这一段是什么意思？','complete':True})
        request=self.calls[-1]
        self.assertEqual(str(request.url),'http://pc.test/v1/audio/transcriptions')
        self.assertIn('祥祥'.encode(),request.content)
        self.assertIn(b'RIFF',request.content)
        self.assertNotIn('origin',request.headers);self.assertNotIn('cookie',request.headers)
        self.assertFalse(hasattr(self.service,'db'))

    async def test_invalid_truncated_wrong_rate_and_long_audio_never_reach_model(self):
        for raw in (b'wrong',wav()[:-8],wav(rate=32000),wav(seconds=28.1),b'x'*(MAX_BYTES+1)):
            with self.assertRaises(HTTPException):await self.service.transcribe(raw)
        self.assertEqual(self.calls,[])

    async def test_busy_incomplete_and_backend_errors_are_not_questions(self):
        async with self.service.lock:
            with self.assertRaises(HTTPException) as result:await self.service.transcribe(wav())
            self.assertEqual(result.exception.status_code,429)
        self.complete=False
        with self.assertRaises(HTTPException) as result:await self.service.transcribe(wav())
        self.assertEqual(result.exception.status_code,502)
        for code in (429,500):
            self.reply=code
            with self.assertRaises(HTTPException) as result:await self.service.transcribe(wav())
            self.assertEqual(result.exception.status_code,429 if code==429 else 503)
            self.assertNotIn('private',result.exception.detail)

    async def test_routes_check_origin_header_type_and_streaming_size(self):
        app=FastAPI()
        def protect(request):
            if request.headers.get('x-book-assistant')!='1' or request.headers.get('origin')!='http://reader.test':raise HTTPException(403)
        install_voice_input(app,self.service,protect)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://reader.test') as client:
            headers={'X-Book-Assistant':'1','Origin':'http://reader.test','Content-Type':'audio/wav'}
            self.assertEqual((await client.post('/_assist/voice/transcribe',content=wav())).status_code,403)
            self.assertEqual((await client.post('/_assist/voice/transcribe',headers={**headers,'Content-Type':'application/json'},content=b'{}')).status_code,415)
            async def chunks():
                for _ in range(5):yield b'x'*250000
            self.assertEqual((await client.post('/_assist/voice/transcribe',headers=headers,content=chunks())).status_code,413)
            self.assertFalse(self.calls)
            self.assertEqual((await client.post('/_assist/voice/transcribe',headers=headers,content=wav())).status_code,200)
            self.assertIn('registerProcessor',(await client.get('/_assist/assets/voice-capture-v1.js')).text)

    async def test_unconfigured_service_is_reported_without_exposing_environment(self):
        self.assertFalse((await VoiceInput('').status())['ready'])


if __name__=='__main__':unittest.main()
