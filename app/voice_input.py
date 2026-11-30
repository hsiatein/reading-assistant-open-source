"""Bounded, stateless audio forwarding. ASR always runs on the configured PC."""
import asyncio
import io
import os
from pathlib import Path
import wave

import httpx
from fastapi import HTTPException, Request
from fastapi.responses import FileResponse

MAX_BYTES = 1_000_000


class VoiceInput:
    def __init__(self, url=None, transport=None):
        self.url = (os.getenv('ASSIST_ASR_URL', '') if url is None else url).rstrip('/')
        self.transport = transport
        self.lock = asyncio.Lock()

    async def request(self, path, raw=None):
        if not self.url:
            raise HTTPException(503, '尚未配置语音识别服务：ASSIST_ASR_URL。')
        try:
            async with httpx.AsyncClient(trust_env=False, follow_redirects=False,
                    timeout=100 if raw is not None else 4, transport=self.transport) as client:
                if raw is None:
                    response = await client.get(self.url + path)
                else:
                    response = await client.post(self.url + path,
                        files={'file': ('question.wav', raw, 'audio/wav')},
                        data={'language': 'zh', 'prompt': '人名：祥子、祥祥、小祥。'})
            if response.status_code == 429:
                raise HTTPException(429, '语音识别正忙，请稍后再说一次。', headers={'Retry-After': '2'})
            response.raise_for_status()
            data = response.json()
            if not isinstance(data, dict):
                raise ValueError('invalid response')
            return data
        except (httpx.HTTPError, ValueError) as error:
            raise HTTPException(503, '本机 Qwen 语音识别暂不可用，请检查 ASR 容器。') from error

    async def status(self):
        try:
            result = await self.request('/healthz')
            return {key: result.get(key) for key in ('ready', 'model', 'device', 'busy')}
        except HTTPException as error:
            return {'ready': False, 'detail': error.detail}

    async def transcribe(self, raw):
        if not 44 < len(raw) <= MAX_BYTES:
            raise HTTPException(413, '语音片段大小无效，请控制在 28 秒内。')
        try:
            with wave.open(io.BytesIO(raw)) as audio:
                frames = audio.getnframes()
                if (audio.getnchannels() != 1 or audio.getsampwidth() != 2
                        or audio.getframerate() != 16000 or not 1600 <= frames <= 16000 * 28
                        or len(audio.readframes(frames)) != frames * 2):
                    raise ValueError('invalid audio')
        except (ValueError, EOFError, wave.Error) as error:
            raise HTTPException(400, '需要完整的 16 kHz 单声道 PCM WAV 音频。') from error
        if self.lock.locked():
            raise HTTPException(429, '正在识别另一段语音，请稍后再说一次。')
        async with self.lock:
            data = await self.request('/v1/audio/transcriptions', raw)
        text = data.get('text')
        if data.get('complete') is not True or not isinstance(text, str) or len(text) > 8000:
            raise HTTPException(502, '本次识别未完整结束，请缩短问题再说一次。')
        return {'text': text.strip(), 'complete': True}


def install_voice_input(app, service, protect):
    @app.get('/_assist/voice/status')
    async def status():
        return await service.status()

    @app.post('/_assist/voice/transcribe')
    async def transcribe(request: Request):
        protect(request)
        if request.headers.get('content-type', '').split(';')[0] not in ('audio/wav', 'audio/x-wav'):
            raise HTTPException(415, '请提交 WAV 音频。')
        raw = bytearray()
        async for chunk in request.stream():
            raw.extend(chunk)
            if len(raw) > MAX_BYTES:
                raise HTTPException(413, '语音片段过大。')
        return await service.transcribe(bytes(raw))

    @app.get('/_assist/assets/voice-capture-v1.js')
    async def processor():
        return FileResponse(Path(__file__).with_name('voice-capture.js'),
            media_type='text/javascript', headers={'Cache-Control': 'no-cache'})
