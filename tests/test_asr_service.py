"""Run inside the ASR image; exercises upload/decoder boundaries without loading weights."""
import asyncio
import importlib.util
import io
import sys
from pathlib import Path
import threading
import unittest
from unittest.mock import patch
import wave

from fastapi import HTTPException, UploadFile
from fastapi.testclient import TestClient
import numpy as np

source = Path(__file__).resolve().parents[1] / 'asr-container/server.py'
sys.path.insert(0, str(source.parent))
import audio_decode
spec = importlib.util.spec_from_file_location('asr_server', source)
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)


def wav(seconds=1, rate=8000, channels=2):
    output = io.BytesIO()
    with wave.open(output, 'wb') as stream:
        stream.setnchannels(channels)
        stream.setsampwidth(2)
        stream.setframerate(rate)
        stream.writeframes(b'\0\0' * int(rate*seconds) * channels)
    return output.getvalue()


class DecoderTests(unittest.TestCase):
    def test_microphone_pcm_fast_path_has_exact_samples_and_no_libav_call(self):
        samples = np.array([-32768, -16384, 0, 16384, 32767] * 400, dtype='<i2')
        output = io.BytesIO()
        with wave.open(output, 'wb') as stream:
            stream.setparams((1, 2, 16000, 0, 'NONE', 'not compressed'))
            stream.writeframes(samples.tobytes())
        with patch.object(audio_decode.av, 'open', side_effect=AssertionError('PCM needs no decoder')):
            audio = server.decode_audio(output.getvalue())
        np.testing.assert_array_equal(audio, samples.astype(np.float32) / 32768)

    def test_incomplete_pcm_is_rejected(self):
        with self.assertRaises(HTTPException) as error:
            server.decode_audio(wav(rate=16000, channels=1)[:-2])
        self.assertEqual(error.exception.status_code, 400)

    def test_both_decoder_paths_enforce_duration_limit(self):
        with patch.object(audio_decode, 'MAX_SECONDS', 1):
            for rate, channels in [(16000, 1), (48000, 2)]:
                with self.subTest(rate=rate), self.assertRaises(HTTPException) as error:
                    server.decode_audio(wav(2, rate=rate, channels=channels))
                self.assertEqual(error.exception.status_code, 413)

    def test_stereo_is_resampled_to_16k_mono(self):
        audio = server.decode_audio(wav())
        self.assertEqual(audio.shape, (16000,))
        self.assertEqual(audio.dtype, np.dtype('float32'))

    def test_bad_audio_and_url_text_are_rejected(self):
        for raw in [b'', b'not audio', b'https://example.com/recording.wav', wav(.01)]:
            with self.subTest(raw=raw[:16]), self.assertRaises(HTTPException) as error:
                server.decode_audio(raw)
            self.assertEqual(error.exception.status_code, 400)

    def test_long_audio_is_rejected_not_silently_truncated(self):
        with patch.object(audio_decode, 'MAX_SECONDS', 1):
            with self.assertRaises(HTTPException) as error:
                server.decode_audio(wav(2))
        self.assertEqual(error.exception.status_code, 413)


class ApiTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(server.app)
        server.ready = True
        server.languages = {'zh': 'Chinese', 'chinese': 'Chinese'}
        server.busy = asyncio.Lock()

    def post(self, **kwargs):
        return self.client.post('/v1/audio/transcriptions', files={'file': ('test.wav', wav())}, **kwargs)

    def test_invalid_language_model_and_format(self):
        for data, code in [({'language': 'made-up'}, 400), ({'model': 'unknown'}, 400),
                           ({'response_format': 'srt'}, 422)]:
            with self.subTest(data=data):
                self.assertEqual(self.post(data=data).status_code, code)

    def test_cross_origin_rejected(self):
        self.assertEqual(self.post(headers={'Origin': 'https://example.com'}).status_code, 403)

    def test_upload_limit_including_chunked_requests(self):
        with patch.object(server, 'MAX_BYTES', 32):
            self.assertEqual(self.post().status_code, 413)
            response = self.client.post('/v1/audio/transcriptions',
                                        content=iter([b'x'*40000, b'x'*40000]))
            self.assertEqual(response.status_code, 413)

    def test_gpu_busy_and_not_ready(self):
        server.ready = False
        self.assertEqual(self.post().status_code, 503)
        server.ready = True
        asyncio.run(server.busy.acquire())
        response = self.post()
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.headers['Retry-After'], '2')
        server.busy.release()

    def test_language_and_prompt_forwarding_and_text_response(self):
        with patch.object(server, 'transcribe', return_value={'text': '你好', 'complete': True}) as infer:
            response = self.post(data={'language': 'zh', 'prompt': '祥子', 'response_format': 'text'})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.text, '你好')
        self.assertEqual(response.headers['Cache-Control'], 'no-store')
        self.assertEqual(infer.call_args.args[1:], ('Chinese', '祥子'))

    def test_incomplete_text_is_not_reported_as_success(self):
        with patch.object(server, 'transcribe', return_value={'text': '部分', 'complete': False}):
            response = self.post(data={'response_format': 'text'})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()['detail']['partial_text'], '部分')


class CancellationTests(unittest.IsolatedAsyncioTestCase):
    async def test_disconnect_keeps_gpu_slot_until_worker_finishes(self):
        entered, release = threading.Event(), threading.Event()
        def work(*args):
            entered.set()
            release.wait(5)
            return {'text': '', 'complete': True}
        server.ready = True
        server.busy = asyncio.Lock()
        with patch.object(server, 'transcribe', side_effect=work):
            task = asyncio.create_task(server.transcription(UploadFile(io.BytesIO(wav()))))
            try:
                self.assertTrue(await asyncio.to_thread(entered.wait, 2))
                task.cancel()
                await asyncio.sleep(.05)
                self.assertTrue(server.busy.locked())
            finally:
                release.set()
            with self.assertRaises(asyncio.CancelledError):
                await task
        self.assertFalse(server.busy.locked())


if __name__ == '__main__':
    unittest.main()
