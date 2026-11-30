"""Exercise cache persistence and inter-process inference locking on both OSes."""
import io
import json
import multiprocessing
import os
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import wave

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'voice'))
from cache_client import VoiceCache, wav_info


def generate(profile, cache, endpoint, results):
    try:
        item = VoiceCache(profile, cache, endpoint).generate('A cache test.')
        results.put((item['sha256'], item['cache_hit']))
    except Exception as exc:
        results.put(('error', repr(exc)))


class VoiceCacheTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        for name in ('gpt', 'sovits', 'reference', 'api_v2.py',
                     'GPT_SoVITS/TTS_infer_pack/TTS.py', 'requirements-amd.lock.txt'):
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b'test fixture')
        self.profile = self.root / 'profile.json'
        self.profile.write_text(json.dumps(dict(
            model_root=str(self.root), id='test', version='v2ProPlus',
            gpt_weights='gpt', sovits_weights='sovits', reference='reference',
            prompt_text='Reference.', prompt_lang='en', inference={})), encoding='utf-8')
        self.cache = self.root / 'cache'
        self.requests = 0
        wav = io.BytesIO()
        with wave.open(wav, 'wb') as output:
            output.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
            output.writeframes(b'\xe8\x03\x18\xfc' * 4000)
        self.audio = wav.getvalue()
        owner = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                owner.requests += 1
                time.sleep(.2)
                self.send_response(200)
                self.send_header('Content-Length', str(len(owner.audio)))
                self.end_headers()
                self.wfile.write(owner.audio)

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.endpoint = 'http://127.0.0.1:' + str(self.server.server_port)

    def test_parallel_misses_infer_once_and_persist(self):
        ctx = multiprocessing.get_context('spawn')
        results = ctx.Queue()
        workers = [ctx.Process(target=generate, args=(self.profile, self.cache, self.endpoint, results)) for _ in range(3)]
        for worker in workers:
            worker.start()
        for worker in workers:
            worker.join(15)
            if worker.is_alive():
                worker.terminate()
                worker.join()
            self.assertEqual(worker.exitcode, 0)
        items = [results.get(timeout=2) for _ in workers]
        self.assertEqual(len({item[0] for item in items}), 1, items)
        self.assertEqual(sum(item[1] is False for item in items), 1, items)
        self.assertEqual(self.requests, 1)
        client = VoiceCache(self.profile, self.cache, self.endpoint)
        with patch.object(client.opener, 'open', side_effect=AssertionError('Cache must work offline')):
            self.assertTrue(client.generate('A cache test.')['cache_hit'])

    def test_runtime_separates_cache_without_changing_native_identity(self):
        with patch.dict(os.environ):
            os.environ.pop('READING_VOICE_RUNTIME', None)
            native = VoiceCache(self.profile, self.cache).key_for('Hello')
            runtime = self.root / 'runtime.json'
            runtime.write_text('{"platform":"linux-wsl2"}', encoding='utf-8')
            os.environ['READING_VOICE_RUNTIME'] = str(runtime)
            self.assertNotEqual(native, VoiceCache(self.profile, self.cache).key_for('Hello'))
            os.environ.pop('READING_VOICE_RUNTIME')
            self.assertEqual(native, VoiceCache(self.profile, self.cache).key_for('Hello'))

    def test_corrupt_audio_is_regenerated(self):
        client = VoiceCache(self.profile, self.cache, self.endpoint)
        item = client.generate('Hello')
        Path(item['path']).write_bytes(b'corrupted')
        self.assertFalse(client.generate('Hello')['cache_hit'])
        self.assertEqual(self.requests, 2)

    def test_pcm_rms_uses_signed_samples_without_integer_overflow(self):
        import array
        import math
        samples = [-32768, 32767, -1, 0, 1, 16384, -16384] * 1000
        pcm = array.array('h', samples)
        if sys.byteorder != 'little': pcm.byteswap()
        data = io.BytesIO()
        with wave.open(data, 'wb') as output:
            output.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
            output.writeframes(pcm.tobytes())
        expected = math.sqrt(sum(x*x for x in samples)/len(samples))/32768
        self.assertAlmostEqual(wav_info(data.getvalue())['rms'], expected, places=14)


if __name__ == '__main__':
    unittest.main()
