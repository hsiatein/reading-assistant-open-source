"""Sentence audio cache and bounded, foreground-first inference queue on the 服务器."""
import asyncio
import hashlib
import io
import json
import os
from pathlib import Path
import re
import time
import unicodedata
import wave

import httpx
from fastapi import HTTPException, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field

HEX = re.compile(r'^[a-f0-9]{64}$')


def normalize(text):
    return ' '.join(unicodedata.normalize('NFC', text).split())


def audio_info(data):
    with wave.open(io.BytesIO(data)) as audio:
        frames = audio.getnframes(); rate = audio.getframerate()
        if audio.getnchannels() != 1 or audio.getsampwidth() != 2 or rate != 32000:
            raise ValueError('Invalid voice audio format')
        if frames < rate * .15 or len(audio.readframes(frames)) != frames * 2:
            raise ValueError('Truncated voice audio')
    return frames/rate


class Prepare(BaseModel):
    model_config = ConfigDict(extra='forbid')
    session: str = Field(pattern=r'^[a-zA-Z0-9-]{8,80}$')
    sequence: int = Field(ge=0, le=2**53-1)
    texts: list[str] = Field(min_length=1, max_length=4)


class Release(BaseModel):
    model_config = ConfigDict(extra='forbid')
    session: str = Field(pattern=r'^[a-zA-Z0-9-]{8,80}$')
    sequence: int = Field(ge=0, le=2**53-1)


class SpeechService:
    def __init__(self, directory, endpoint=''):
        self.directory = Path(directory); self.directory.mkdir(parents=True, exist_ok=True)
        self.endpoint = endpoint.rstrip('/')
        self.profile = None; self.online = False; self.checked = 0; self.name = 'GPT-SoVITS'
        self.profile_lock = asyncio.Lock()
        self.jobs = {}; self.sessions = {}; self.order = 0
        self.wake = asyncio.Event(); self.worker = None
        self.client = None
        try:
            old = json.loads((self.directory/'profile.json').read_text())
            if HEX.fullmatch(old['profile']): self.profile = old['profile']
        except (OSError, ValueError, KeyError, TypeError): pass

    async def start(self):
        self.client = httpx.AsyncClient(trust_env=False, timeout=httpx.Timeout(330, connect=3))
        self.worker = asyncio.create_task(self.work())

    async def close(self):
        if self.worker:
            self.worker.cancel()
            await asyncio.gather(self.worker, return_exceptions=True)
        if self.client: await self.client.aclose()

    async def status(self):
        async with self.profile_lock:
            if time.monotonic() - self.checked > 5:
                self.online = False
                try:
                    if not self.endpoint: raise ValueError('Voice endpoint is not configured')
                    response = await self.client.get(self.endpoint+'/status', timeout=2)
                    response.raise_for_status(); data = response.json()
                    if not HEX.fullmatch(data['profile']): raise ValueError('Invalid voice profile')
                    self.profile = data['profile']; self.online = bool(data['ready'])
                    self.name = str(data.get('name','GPT-SoVITS'))[:80]
                    part = self.directory/'profile.part'
                    part.write_text(json.dumps({'profile':self.profile}), encoding='utf-8')
                    os.replace(part, self.directory/'profile.json')
                except (httpx.HTTPError, ValueError, KeyError, TypeError): pass
                self.checked = time.monotonic()
        return {'ready':self.online, 'cache_available':bool(self.profile), 'profile':self.profile,
                'name':self.name, 'prefetch':3, 'configured':bool(self.endpoint), 'fallback':'browser',
                'detail':'电脑语音服务已连接' if self.online else '电脑语音服务未连接；已缓存的句子仍可播放。'}

    def key_for(self, text):
        return hashlib.sha256(json.dumps({'profile':self.profile, 'text':text},
                                        ensure_ascii=False, sort_keys=True).encode()).hexdigest()

    def cached(self, key):
        path = self.directory/(key+'.wav')
        try:
            item = json.loads(path.with_suffix('.json').read_text(encoding='utf-8'))
            data = path.read_bytes()
            if item['sha256'] != hashlib.sha256(data).hexdigest(): return None
            seconds = audio_info(data)
            return {'key':key, 'state':'ready', 'url':'/_assist/speech/audio/'+key+'.wav',
                    'seconds':seconds, 'cache_hit':True}
        except (OSError, ValueError, KeyError, TypeError, wave.Error, EOFError): return None

    def describe(self, key):
        hit = self.cached(key)
        if hit: return hit
        job = self.jobs.get(key)
        if not job: raise HTTPException(404, '预取已取消，请重新朗读。')
        if job['state'] == 'ready':
            job.update(state='error',error='音频缓存不完整，点击继续将重新生成本句。')
        return {k:job[k] for k in ('key','state','error') if k in job}

    def prune(self):
        now = time.monotonic()
        self.sessions = {k:v for k,v in self.sessions.items() if v['expires'] > now}
        wanted = {key for session in self.sessions.values() for key in session['keys']}
        for key, job in list(self.jobs.items()):
            if job['state'] != 'running' and key not in wanted: del self.jobs[key]

    def release(self, session, sequence):
        previous = self.sessions.get(session)
        if previous and previous['sequence'] > sequence: return
        # Keep a tombstone so a delayed prepare cannot resurrect canceled prefetch.
        self.sessions[session] = {'sequence':sequence, 'keys':[], 'expires':time.monotonic()+600}
        self.prune()

    async def prepare(self, body, *, background=False):
        texts = [normalize(t) for t in body.texts]
        if any(not t or len(t)>500 for t in texts):
            raise HTTPException(422, '每句须为 1–500 字。超长句请按分句边界拆分。')
        await self.status(); self.prune()
        if not self.profile: raise HTTPException(503, '请先启动电脑上的 GPT-SoVITS 朗读服务。')
        old = self.sessions.get(body.session)
        if old and old['sequence'] > body.sequence: raise HTTPException(409, '朗读位置已改变。')
        if body.session not in self.sessions and len(self.sessions) >= 64:
            raise HTTPException(429, '朗读会话过多，请稍后重试。')
        keys = [self.key_for(t) for t in texts]
        if not self.online and not self.cached(keys[0]):
            raise HTTPException(503, 'GPT-SoVITS 未连接，当前句没有缓存，请使用系统配音。')
        if not self.online:
            keys=[key for key in keys if self.cached(key)]
            self.sessions[body.session]={'sequence':body.sequence,'keys':keys,'expires':time.monotonic()+600}
            return {'profile':self.profile,'items':[self.describe(key) for key in keys]}
        # Limit total pending work, regardless of the number of browser tabs.
        new = {key for key in keys if key not in self.jobs and not self.cached(key)}
        if len(self.jobs)+len(new)>128: raise HTTPException(429, '语音队列已满，请稍后重试。')
        self.sessions[body.session] = {'sequence':body.sequence, 'keys':keys, 'expires':time.monotonic()+600, 'background':background}
        for key, text in zip(keys,texts):
            if self.cached(key): continue
            if key not in self.jobs or self.jobs[key]['state'] in ('error','ready'):
                self.order += 1
                self.jobs[key] = {'key':key, 'text':text, 'profile':self.profile,
                                  'state':'queued', 'order':self.order}
        self.prune(); self.wake.set()
        return {'profile':self.profile, 'items':[self.describe(key) for key in keys]}

    async def work(self):
        while True:
            self.prune()
            reading = [session for session in self.sessions.values() if not session.get('background')]
            foreground = {session['keys'][0] for session in reading if session['keys']}
            reading_keys = {key for session in reading for key in session['keys']}
            pending = [job for job in self.jobs.values() if job['state']=='queued']
            if not pending:
                self.wake.clear()
                await self.wake.wait(); continue
            job = min(pending, key=lambda row:(0 if row['key'] in foreground else 1 if row['key'] in reading_keys else 2, row['order']))
            job['state'] = 'running'
            try:
                async with self.client.stream('POST', self.endpoint+'/render',
                                              headers={'X-Book-Assistant':'1'},
                                              json={'text':job['text'], 'profile':job['profile']}) as response:
                    response.raise_for_status()
                    if response.headers.get('X-Voice-Profile') != job['profile']: raise ValueError('Voice changed')
                    chunks = []; size = 0
                    async for chunk in response.aiter_bytes():
                        size += len(chunk)
                        if size > 16*1024*1024: raise ValueError('Voice response too large')
                        chunks.append(chunk)
                    data = b''.join(chunks)
                    sha = hashlib.sha256(data).hexdigest()
                    if sha != response.headers.get('X-Audio-SHA256'): raise ValueError('Audio hash mismatch')
                    seconds = audio_info(data)
                key = job['key']; part = self.directory/(key+'.part')
                part.write_bytes(data); os.replace(part, self.directory/(key+'.wav'))
                part.write_text(json.dumps({'sha256':sha, 'profile':job['profile'], 'text':job['text'],
                                            'seconds':seconds}, ensure_ascii=False), encoding='utf-8')
                os.replace(part, self.directory/(key+'.json')); job['state'] = 'ready'
            except (httpx.HTTPError, ValueError, OSError, wave.Error, EOFError):
                self.checked = 0
                job.update(state='error', error='该句尚未缓存，电脑语音服务暂不可用或生成失败。请检查服务后继续，或切换浏览器音色。')


def install_speech(app, service, protect):
    @app.get('/_assist/speech/status')
    async def status(): return await service.status()

    @app.post('/_assist/speech/prepare')
    async def prepare(body:Prepare, request:Request):
        protect(request); return await service.prepare(body)

    @app.post('/_assist/speech/release')
    async def release(body:Release, request:Request):
        protect(request); service.release(body.session, body.sequence); return {'ok':True}

    @app.get('/_assist/speech/jobs/{key}')
    async def job(key:str):
        if not HEX.fullmatch(key): raise HTTPException(404)
        return service.describe(key)

    @app.get('/_assist/speech/audio/{name}')
    async def audio(name:str):
        if not name.endswith('.wav') or not HEX.fullmatch(name[:-4]): raise HTTPException(404)
        if not service.cached(name[:-4]): raise HTTPException(404, '音频缓存不存在或不完整。')
        return FileResponse(service.directory/name, media_type='audio/wav',
                            headers={'Cache-Control':'private, max-age=31536000, immutable'})
