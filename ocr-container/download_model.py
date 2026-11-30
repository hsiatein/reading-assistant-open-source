"""Download only data/weights from the pinned Apache-2.0 upstream model.

Requires httpx. HTTPS_PROXY is optional. Remote Python code is never downloaded.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import httpx

MODEL = 'PaddlePaddle/PaddleOCR-VL-1.6'
REVISION = 'c5630abae1d940eafe0697512a0325494b02ab42'
NAMES = {'LICENSE', 'README.md', 'model.safetensors', 'added_tokens.json',
         'chat_template.jinja', 'config.json', 'generation_config.json',
         'preprocessor_config.json', 'processor_config.json', 'special_tokens_map.json',
         'tokenizer.json', 'tokenizer.model', 'tokenizer_config.json'}

def valid(path, item):
    if not path.is_file() or path.stat().st_size != item['size']:
        return False
    if 'lfs' in item:
        with path.open('rb') as source:
            return hashlib.file_digest(source, 'sha256').hexdigest() == item['lfs']['sha256']
    raw = path.read_bytes()
    return hashlib.sha1(b'blob '+str(len(raw)).encode()+b'\0'+raw).hexdigest() == item['blobId']

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    with httpx.Client(proxy=os.getenv('HTTPS_PROXY') or None, trust_env=False,
                      follow_redirects=True, timeout=120) as client:
        response = client.get(f'https://huggingface.co/api/models/{MODEL}/revision/{REVISION}?blobs=true')
        response.raise_for_status()
        info = response.json()
        assert info['sha'] == REVISION
        files = {x['rfilename']: x for x in info['siblings']}
        for name in sorted(NAMES):
            item = files[name]
            target = args.output/name
            if valid(target, item):
                print('Verified', name, flush=True)
                continue
            partial = target.with_suffix(target.suffix+'.partial')
            print('Downloading', name, item['size'], flush=True)
            with client.stream('GET', f'https://huggingface.co/{MODEL}/resolve/{REVISION}/{name}?download=true') as stream:
                stream.raise_for_status()
                with partial.open('wb') as out:
                    for chunk in stream.iter_bytes(1024*1024):
                        out.write(chunk)
            if not valid(partial, item):
                raise RuntimeError('Checksum mismatch: '+name)
            partial.replace(target)
        (args.output/'source.json').write_text(json.dumps({'model':MODEL, 'revision':REVISION,
            'license':'Apache-2.0', 'files':{k:files[k] for k in sorted(NAMES)}}, indent=2)+'\n', encoding='utf-8')
        print('All model files verified.', flush=True)

if __name__ == '__main__':
    main()
