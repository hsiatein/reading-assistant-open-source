"""Measure real HTTP inference on supplied audio; save results only when explicitly requested."""
import argparse
import io
import json
from pathlib import Path
import time
import unicodedata
import wave

import httpx


def normalize(text):
    return ''.join(c for c in unicodedata.normalize('NFKC', text).lower()
                   if c.isalnum())


def distance(a, b):
    row = list(range(len(b)+1))
    for i, x in enumerate(a, 1):
        following = [i]
        for j, y in enumerate(b, 1):
            following.append(min(following[-1]+1, row[j]+1, row[j-1]+(x != y)))
        row = following
    return row[-1]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--url', required=True)
    parser.add_argument('--samples', type=Path, required=True)
    parser.add_argument('--long-text', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    expected = {
        'container-short.wav': '这是阅读助手的容器语音测试。我们沿用之前的参数，让讲解清晰自然。',
        'container-long.wav': '下面用三个时间步说明循环神经网络如何更新状态。'
                              + args.long_text.read_text(encoding='utf-8').strip(),
    }
    report = {'results': []}
    with httpx.Client(base_url=args.url, timeout=150, trust_env=False) as client:
        response = client.get('/healthz')
        response.raise_for_status()
        report['health'] = response.json()
        for filename, language in [('container-short.wav', 'zh'), ('container-short.wav', 'zh'),
                                   ('container-long.wav', 'zh'), ('container-short.wav', '')]:
            started = time.monotonic()
            response = client.post('/v1/audio/transcriptions',
                files={'file': (filename, (args.samples/filename).read_bytes(), 'audio/wav')},
                data={'language': language})
            response.raise_for_status()
            result = response.json()
            if not result['complete']:
                raise RuntimeError('Transcription unexpectedly incomplete')
            target = normalize(expected[filename])
            errors = distance(target, normalize(result['text']))
            entry = {'file': filename, 'requested_language': language or 'auto',
                     'wall_seconds': round(time.monotonic()-started, 3), **result,
                     'reference': expected[filename], 'normalized_edit_distance': errors,
                     'normalized_cer': round(errors/len(target), 5)}
            report['results'].append(entry)
            print(json.dumps(entry, ensure_ascii=False), flush=True)
        silence = io.BytesIO()
        with wave.open(silence, 'wb') as output:
            output.setnchannels(1); output.setsampwidth(2); output.setframerate(16000)
            output.writeframes(bytes(32000))
        response = client.post('/v1/audio/transcriptions', files={'file': ('silence.wav', silence.getvalue())})
        response.raise_for_status()
        assert response.json()['text'] == ''
        report['silence_ok'] = True
        assert client.post('/v1/audio/transcriptions', files={'file': ('bad.wav', b'bad')}).status_code == 400
        report['bad_audio_rejected'] = True
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')


if __name__ == '__main__':
    main()
