"""Bounded, memory-only audio decoding through libav; no temporary files."""
import io
import time
import wave

import av
import numpy as np
from fastapi import HTTPException

SAMPLE_RATE = 16000
MAX_SECONDS = 120
MAX_BYTES = 16 * 1024 * 1024
FORMATS = 'wav,mp3,flac,ogg,matroska,webm,mov,aac,aiff'


class TimedBuffer(io.BytesIO):
    def __init__(self, raw):
        super().__init__(raw)
        self.deadline = time.monotonic() + 20

    def check(self):
        if time.monotonic() > self.deadline:
            raise HTTPException(408, '音频解码超时。')

    def read(self, size=-1):
        self.check()
        return super().read(size)


def deny_external(*args, **kwargs):
    raise ValueError('External audio resources are not allowed')


def decode_audio(raw: bytes):
    if not raw:
        raise HTTPException(400, '音频文件为空。')
    if len(raw) > MAX_BYTES:
        raise HTTPException(413, '音频上传不能超过 16 MiB。')
    # The microphone client sends 16 kHz mono PCM16 WAV. Its samples already
    # have the required format; avoid libav probing/resampling entirely.
    if raw[:4] == b'RIFF' and raw[8:12] == b'WAVE':
        try:
            with wave.open(io.BytesIO(raw), 'rb') as wav:
                if (wav.getnchannels(), wav.getsampwidth(), wav.getframerate(), wav.getcomptype()) == (1, 2, SAMPLE_RATE, 'NONE'):
                    if wav.getnframes() > MAX_SECONDS * SAMPLE_RATE:
                        raise HTTPException(413, f'单次音频最长 {MAX_SECONDS} 秒，请分段提交。')
                    pcm = wav.readframes(wav.getnframes())
                    if len(pcm) != wav.getnframes() * 2:
                        raise HTTPException(400, '音频数据不完整。')
                    if len(pcm) < 3200:
                        raise HTTPException(400, '音频过短或包含无效采样。')
                    return np.frombuffer(pcm, dtype='<i2').astype(np.float32) / 32768.0
        except (wave.Error, EOFError):
            pass  # Float WAV and other supported variants go through libav.
    parts = []
    samples = 0
    source = TimedBuffer(raw)

    def append(frame):
        nonlocal samples
        samples += frame.samples
        if samples > MAX_SECONDS * SAMPLE_RATE:
            raise HTTPException(413, f'单次音频最长 {MAX_SECONDS} 秒，请分段提交。')
        parts.append(frame.to_ndarray().reshape(-1))

    try:
        with av.open(source, mode='r', io_open=deny_external,
                     options={'format_whitelist': FORMATS, 'protocol_whitelist': 'pipe',
                              'threads': '2'}) as container:
            if not container.streams.audio:
                raise ValueError('No audio stream')
            stream = container.streams.audio[0]
            stream.codec_context.thread_count = 2
            resampler = av.AudioResampler(format='flt', layout='mono', rate=SAMPLE_RATE)
            for frame in container.decode(stream):
                source.check()
                # Audio can have timestamp gaps; ASR consumes samples, not video timing.
                frame.pts = None
                for converted in resampler.resample(frame):
                    append(converted)
            for converted in resampler.resample(None):
                append(converted)
    except HTTPException:
        raise
    except (av.FFmpegError, ValueError, OverflowError) as error:
        raise HTTPException(400, '无法解码音频，请使用 WAV、MP3、FLAC、OGG、WebM 或 M4A。') from error
    finally:
        source.close()
    audio = np.concatenate(parts) if parts else np.empty(0, dtype=np.float32)
    if len(audio) < 1600 or not np.isfinite(audio).all():
        raise HTTPException(400, '音频过短或包含无效采样。')
    return audio
