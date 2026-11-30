"""LAN-only, fixed B voice API. The unrestricted GPT-SoVITS API stays on loopback."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from cache_client import VoiceCache, canonical, digest_file, normalized_text, wav_info
from clarity_trial import EQ, normalize, ffmpeg

ROOT = Path(__file__).resolve().parent


class ReadingVoice:
    def __init__(self, endpoint):
        cache = Path(os.environ.get('READING_VOICE_CACHE', str(ROOT/'cache')))
        profile = Path(os.environ.get('READING_VOICE_PROFILE', str(ROOT/'profile-b.json')))
        self.voice = VoiceCache(profile, cache_dir=cache, endpoint=endpoint)
        # Same key and processing as build_lesson.py: existing B audio is reusable.
        self.processing = {'preset':'B-v1', 'eq':EQ, 'loudness_lufs':-20, 'true_peak_db':-1.5, 'lra':11,
                           'processor_sha256':digest_file(ROOT/'clarity_trial.py'),
                           'ffmpeg':subprocess.check_output(['ffmpeg','-version'], text=True).splitlines()[0]}
        self.fingerprint = hashlib.sha256(canonical({'voice':self.voice.identity, 'processing':self.processing}).encode()).hexdigest()
        self.processed = cache/'processed'; self.processed.mkdir(exist_ok=True)
        self.lock = threading.Lock()

    def render(self, text):
        started = time.monotonic()
        with self.lock:
            raw = self.voice.generate(text)
            key = hashlib.sha256(canonical({'raw_sha256':raw['sha256'], 'processing':self.processing}).encode()).hexdigest()
            target = self.processed/(key+'.wav'); meta = target.with_suffix('.json')
            hit = False
            try:
                info = json.loads(meta.read_text(encoding='utf-8'))
                assert digest_file(target) == info['sha256']
                wav_info(target.read_bytes()); hit = True
            except (OSError, ValueError, KeyError, AssertionError):
                part = target.with_suffix('.part.wav')
                try:
                    info = normalize(Path(raw['path']), part, EQ)
                except AssertionError as exc:
                    if str(exc) != 'Loudness comparison mismatch': raise
                    # FFmpeg's processing summary can disagree with the emitted short
                    # 32 kHz file. Validate the actual artifact, retaining the same B DSP.
                    measured = ffmpeg('-i',part,'-af','loudnorm=I=-20:TP=-1.5:LRA=11:print_format=json','-f','null','-')
                    stats, _ = json.JSONDecoder().raw_decode(measured.stderr[measured.stderr.rfind('{'):])
                    assert abs(float(stats['input_i'])+20)<.7 and float(stats['input_tp'])<-.5, 'Short audio loudness verification failed'
                    info = {**wav_info(part.read_bytes()), 'path':str(part), 'sha256':digest_file(part),
                            'prefilter':EQ, 'loudness':{'output_i':stats['input_i'], 'output_tp':stats['input_tp'],
                                                      'verification':'measured emitted WAV'}}
                os.replace(part, target); info['path'] = str(target)
                part = meta.with_suffix('.part')
                part.write_text(json.dumps(info, ensure_ascii=False, indent=2), encoding='utf-8')
                os.replace(part, meta)
            return target.read_bytes(), info, raw['cache_hit'] and hit, time.monotonic()-started


def serve(host, port, endpoint):
    voice = ReadingVoice(endpoint)

    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            super().setup(); self.connection.settimeout(330)

        def respond(self, status, data, headers=None):
            self.send_response(status)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Content-Type-Options', 'nosniff')
            for name, value in (headers or {}).items(): self.send_header(name, str(value))
            self.end_headers(); self.wfile.write(data)

        def error(self, status, message):
            self.respond(status, json.dumps({'detail':message}, ensure_ascii=False).encode())

        def do_GET(self):
            if self.path != '/status': return self.error(404, 'Not found')
            ready = False
            try:
                with voice.voice.opener.open(endpoint+'/docs', timeout=1) as response: ready = response.status == 200
            except OSError: pass
            self.respond(200, json.dumps({'profile':voice.fingerprint, 'name':voice.voice.profile.get('name', 'GPT-SoVITS'),
                                         'ready':ready, 'cache':True, 'max_chars':500,
                                         'optimization':voice.voice.identity.get('runtime',{}).get('optimization',{}).get('features',{})}, ensure_ascii=False).encode())

        def do_POST(self):
            if self.path != '/render': return self.error(404, 'Not found')
            # The NAS is the client. A random website cannot submit browser form requests.
            if self.headers.get('Origin') or self.headers.get('X-Book-Assistant') != '1':
                return self.error(403, 'Backend requests only')
            try:
                length = int(self.headers.get('Content-Length', '0'))
                if not 0 < length <= 8192: return self.error(413, 'Invalid body size')
                body = json.loads(self.rfile.read(length))
                if set(body) != {'text','profile'} or not isinstance(body['text'], str): raise ValueError()
                text = normalized_text(body['text'])
                if not text or len(text) > 500: raise ValueError()
            except (ValueError, TypeError): return self.error(400, 'Expected one sentence, at most 500 characters')
            if body['profile'] != voice.fingerprint: return self.error(409, 'Voice profile changed')
            try:
                data, info, hit, elapsed = voice.render(text)
                self.send_response(200)
                for name, value in {'Content-Type':'audio/wav', 'Content-Length':len(data),
                                    'X-Voice-Profile':voice.fingerprint, 'X-Audio-SHA256':info['sha256'],
                                    'X-Voice-Cache':'hit' if hit else 'miss', 'X-Voice-Seconds':round(elapsed,3)}.items():
                    self.send_header(name, str(value))
                self.end_headers(); self.wfile.write(data)
                print(json.dumps({'event':'render', 'sha256':info['sha256'], 'cache_hit':hit,
                                  'seconds':round(elapsed,3), 'audio_seconds':info['seconds']}), flush=True)
            except (BrokenPipeError, ConnectionResetError): pass
            except Exception as exc:
                print(f'render failed: {type(exc).__name__}: {exc}', flush=True)
                self.error(503, '语音生成失败，请查看电脑上的 reading.stderr.log')

    server = ThreadingHTTPServer((host,port), Handler)
    print(json.dumps({'listen':f'http://{host}:{port}', 'profile':voice.fingerprint}, ensure_ascii=False), flush=True)
    server.serve_forever()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--host', required=True)
    parser.add_argument('--port', type=int, default=19887)
    parser.add_argument('--endpoint', default='http://127.0.0.1:19886')
    args = parser.parse_args(); serve(args.host, args.port, args.endpoint.rstrip('/'))
