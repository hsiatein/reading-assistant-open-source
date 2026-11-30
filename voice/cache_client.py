"""Content-addressed WAV cache for the local, single-profile GPT-SoVITS API.

Only successful, validated WAVs are committed. A process lock serializes requests
because GPT-SoVITS holds mutable model/prompt state. Metadata records cache hits.
"""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import time
import unicodedata
import urllib.request
import wave
import numpy as np

ROOT = Path(__file__).resolve().parent


def digest_file(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''): h.update(block)
    return h.hexdigest()


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'))


def normalized_text(text):
    # Preserve punctuation, case, decimals, and pronunciation-sensitive content.
    return ' '.join(unicodedata.normalize('NFC', text).split())


def wav_info(data):
    with wave.open(io.BytesIO(data)) as wav:
        result = {'sample_rate':wav.getframerate(), 'channels':wav.getnchannels(),
                  'sample_width':wav.getsampwidth(), 'frames':wav.getnframes()}
        pcm = wav.readframes(wav.getnframes())
    assert result['sample_width'] == 2 and result['channels'] == 1, 'Expected mono PCM16 WAV'
    assert len(pcm) == result['frames'] * 2 and result['frames'] > result['sample_rate'] * .15, 'Empty/truncated WAV'
    samples = np.frombuffer(pcm, dtype='<i2').astype(np.float64)
    rms = float(np.sqrt(np.dot(samples, samples)/len(samples))/32768)
    assert rms > .0001, 'Unexpected silence'
    result.update(seconds=result['frames']/result['sample_rate'], rms=rms)
    return result


class VoiceCache:
    def __init__(self, profile_path=ROOT/'profile.json', cache_dir=ROOT/'cache', endpoint='http://127.0.0.1:19886'):
        self.profile = json.loads(Path(profile_path).read_text(encoding='utf-8'))
        self.model_root = Path(self.profile['model_root'])
        self.cache = Path(cache_dir); self.cache.mkdir(parents=True, exist_ok=True)
        self.endpoint = endpoint.rstrip('/')
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        self.identity = {
            'schema':1, 'normalizer':'NFC-space-v1', 'engine':'GPT-SoVITS-local-api-v2',
            'profile':self.profile['id'], 'version':self.profile['version'],
            'precision':'fp16', 'device':'AMD-ROCm', 'miopen_find_mode':'FAST',
            'models':{name:digest_file(self.model_root/self.profile[name]) for name in ['gpt_weights','sovits_weights','reference']},
            'prompt_text':self.profile['prompt_text'], 'prompt_lang':self.profile['prompt_lang'],
            'engine_sources':{name:digest_file(self.model_root/name) for name in ['api_v2.py','GPT_SoVITS/TTS_infer_pack/TTS.py','requirements-amd.lock.txt']},
            'inference':self.profile['inference'],
        }
        runtime_identity = os.environ.get('READING_VOICE_RUNTIME')
        if runtime_identity:
            self.identity['runtime'] = json.loads(Path(runtime_identity).read_text(encoding='utf-8'))
        self.profile_hash = hashlib.sha256(canonical(self.identity).encode()).hexdigest()

    def key_for(self, text):
        return hashlib.sha256(canonical({'voice':self.identity,'text':normalized_text(text)}).encode()).hexdigest()

    def _hit(self, key):
        wav, meta = self.cache/(key+'.wav'), self.cache/(key+'.json')
        if not wav.exists() or not meta.exists(): return None
        try:
            item = json.loads(meta.read_text(encoding='utf-8'))
            if item['key'] != key or item['sha256'] != digest_file(wav): return None
            wav_info(wav.read_bytes())
            return {**item,'path':str(wav),'cache_hit':True,'request_seconds':0.0}
        except (ValueError,KeyError,OSError,AssertionError,wave.Error): return None

    def generate(self, text):
        text = normalized_text(text)
        if not text or len(text)>500: raise ValueError('Use nonempty sentence/paragraph chunks of at most 500 characters.')
        key = self.key_for(text)
        hit = self._hit(key)
        if hit: return hit
        # OS releases the lock after crashes; concurrent misses re-check the cache.
        lock = (self.cache/'inference.lock').open('a+b')
        lock.seek(0); lock.write(b'0'); lock.flush(); lock.seek(0)
        try:
            if os.name == 'nt':
                import msvcrt
                acquire = lambda: msvcrt.locking(lock.fileno(),msvcrt.LK_NBLCK,1)
            else:
                import fcntl
                acquire = lambda: fcntl.flock(lock.fileno(),fcntl.LOCK_EX | fcntl.LOCK_NB)
            deadline = time.monotonic()+600
            while True:
                try: acquire(); break
                except OSError:
                    if time.monotonic()>deadline: raise TimeoutError('GPU inference queue timed out')
                    time.sleep(.1)
            hit = self._hit(key)
            if hit: return hit
            payload = {**self.profile['inference'],'text':text,
                       'ref_audio_path':str(self.model_root/self.profile['reference']),
                       'prompt_text':self.profile['prompt_text'],'prompt_lang':self.profile['prompt_lang']}
            request = urllib.request.Request(self.endpoint+'/tts',data=json.dumps(payload,ensure_ascii=False).encode(),headers={'Content-Type':'application/json'})
            started = time.monotonic()
            with self.opener.open(request,timeout=300) as response:
                if response.status!=200: raise RuntimeError('TTS request failed')
                data = response.read()
            info = wav_info(data)
            item = {'key':key,'text':text,'profile_hash':self.profile_hash,'sha256':hashlib.sha256(data).hexdigest(),
                    **info,'generation_seconds':time.monotonic()-started,'created_unix':time.time(),'voice':self.identity}
            part=self.cache/(key+f'.{os.getpid()}.part')
            part.write_bytes(data); os.replace(part,self.cache/(key+'.wav'))
            part.write_text(json.dumps(item,ensure_ascii=False,indent=2),encoding='utf-8');os.replace(part,self.cache/(key+'.json'))
            return {**item,'path':str(self.cache/(key+'.wav')),'cache_hit':False,'request_seconds':time.monotonic()-started}
        finally:
            lock.close()


if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('text');p.add_argument('--endpoint',default='http://127.0.0.1:19886');args=p.parse_args()
    result=VoiceCache(endpoint=args.endpoint).generate(args.text)
    print(json.dumps({k:v for k,v in result.items() if k!='voice'},ensure_ascii=False,indent=2))
