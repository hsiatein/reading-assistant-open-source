"""Offline Qwen3-ASR on the PC's ROCm GPU. One bounded audio request at a time."""
import asyncio
from contextlib import asynccontextmanager
import logging
import os
import time
from typing import Annotated, Literal

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse, PlainTextResponse
import numpy as np
from audio_decode import decode_audio, MAX_BYTES, MAX_SECONDS, SAMPLE_RATE

MODEL_ID = 'Qwen/Qwen3-ASR-0.6B-hf'
MAX_TOKENS = 2048
model = processor = torch = None
decoder = None
ready = False
busy = asyncio.Lock()
languages = {}
gpu_info = {}


def load_model():
    global model, processor, torch, languages, gpu_info, decoder
    import torch as t
    from transformers import AutoModelForMultimodalLM, AutoProcessor
    from transformers.models.qwen3_asr.processing_qwen3_asr import LANGUAGE_CODE_TO_NAME
    torch = t
    torch.set_num_threads(2)
    if not torch.version.hip or not torch.cuda.is_available():
        raise RuntimeError('ROCm GPU is required; refusing silent CPU fallback.')
    # Prefer the discrete GPU, not a smaller integrated GPU exposed by WSL.
    index = max(range(torch.cuda.device_count()),
                key=lambda i: torch.cuda.get_device_properties(i).total_memory)
    torch.cuda.set_device(index)
    props = torch.cuda.get_device_properties(index)
    gpu_info = {'device': props.name, 'torch': torch.__version__, 'hip': torch.version.hip,
                'dtype': 'bfloat16', 'attention': 'sdpa'}
    for code, name in LANGUAGE_CODE_TO_NAME.items():
        languages[code.lower()] = languages[name.lower()] = name
    path = os.getenv('ASR_MODEL_DIR', '/model')
    processor = AutoProcessor.from_pretrained(path, local_files_only=True, trust_remote_code=False)
    model = AutoModelForMultimodalLM.from_pretrained(path, dtype=torch.bfloat16,
        attn_implementation='sdpa', local_files_only=True, trust_remote_code=False).to('cuda').eval()
    warm_started = time.monotonic()
    if os.getenv('ASR_FAST_DECODE', '1') == '1':
        from fast_decode import GraphDecoder
        from audio_attention import install
        install(model)
        decoder = GraphDecoder(model)
        decoder.warm()
    gpu_info.update(decoder='gpu-graph' if decoder else 'transformers', audio_decode='memory',
                    decoder_attention='triton-append' if decoder else 'sdpa',
                    compile_cache=os.getenv('TORCHINDUCTOR_CACHE_DIR'), fallback_requests=0)
    # Warm representative audio sizes before accepting the first user recording.
    # We cache compiled kernels only, never recordings or transcription answers.
    for seconds in (1, 12, 60, 120):
        generate(np.zeros(seconds * SAMPLE_RATE, dtype=np.float32), 'Chinese', None, max_tokens=2)
    gpu_info['warmup_seconds'] = round(time.monotonic() - warm_started, 3)
    logging.getLogger('uvicorn.error').info('Qwen ASR ready: %s', gpu_info)


def generate(audio, language, prompt, max_tokens=MAX_TOKENS):
    inputs = processor.apply_transcription_request(audio=audio, language=language, prompt=prompt)
    inputs = inputs.to(model.device, torch.bfloat16)
    with torch.inference_mode():
        if decoder and decoder.supports(inputs['input_ids'].shape[-1], max_tokens):
            ids = decoder.generate_tokens(inputs, max_new_tokens=max_tokens, max_time=90)
        else:
            if decoder:
                gpu_info['fallback_requests'] += 1
                logging.getLogger('uvicorn.error').info('ASR input exceeds graph capacity; using full Transformers decoder')
            output = model.generate(**inputs, max_new_tokens=max_tokens, max_time=90,
                                    do_sample=False, use_cache=True)
            ids = output[0, inputs['input_ids'].shape[1]:].tolist()
    torch.cuda.synchronize(model.device)
    eos = model.generation_config.eos_token_id
    eos = [eos] if isinstance(eos, int) else (eos or [])
    complete = bool(ids and ids[-1] in eos)
    parsed = processor.decode([ids], return_format='parsed')[0]
    # Language-prefilled requests generate text only, so decode has no language tag.
    return {'text': parsed['transcription'].strip(), 'language': language or parsed['language'],
            'complete': complete}


def transcribe(raw, language, prompt):
    started = time.monotonic()
    audio = decode_audio(raw)
    inference_started = time.monotonic()
    torch.cuda.reset_peak_memory_stats(model.device)
    if float(np.max(np.abs(audio))) < 1e-5:
        result = {'text': '', 'language': language, 'complete': True}
    else:
        result = generate(audio, language, prompt)
    return {**result, 'model': MODEL_ID, 'duration': round(len(audio)/SAMPLE_RATE, 3),
            'inference_seconds': round(time.monotonic()-inference_started, 3),
            'total_seconds': round(time.monotonic()-started, 3),
            'peak_gpu_mib': round(torch.cuda.max_memory_allocated(model.device)/1024**2, 1)}


@asynccontextmanager
async def lifespan(app):
    global ready
    await asyncio.to_thread(load_model)
    ready = True
    yield
    ready = False


app = FastAPI(title='Reading Assistant — Local ASR', docs_url=None, redoc_url=None,
              openapi_url=None, lifespan=lifespan)


@app.middleware('http')
async def bound_upload(request: Request, call_next):
    if request.method == 'POST':
        # The NAS backend calls this service; browsers use the same-origin assistant API.
        if request.headers.get('origin') or request.headers.get('sec-fetch-site') == 'cross-site':
            return JSONResponse({'detail': 'Use a backend client.'}, status_code=403)
        chunks = []
        size = 0
        async for chunk in request.stream():
            size += len(chunk)
            if size > MAX_BYTES + 65536:
                return JSONResponse({'detail': '音频上传不能超过 16 MiB。'}, status_code=413)
            chunks.append(chunk)
        request._body = b''.join(chunks)
    response = await call_next(request)
    response.headers['Cache-Control'] = 'no-store'
    return response


@app.get('/healthz')
async def health():
    return JSONResponse({'ready': ready, 'busy': busy.locked(), 'model': MODEL_ID, **gpu_info,
                         'max_audio_seconds': MAX_SECONDS, 'max_upload_bytes': MAX_BYTES},
                        status_code=200 if ready else 503)


@app.get('/v1/models')
async def models():
    return {'object': 'list', 'data': [{'id': MODEL_ID, 'object': 'model', 'owned_by': 'local'}]}


@app.post('/v1/audio/transcriptions')
async def transcription(
    file: Annotated[UploadFile, File()],
    model_name: Annotated[str, Form(alias='model')] = MODEL_ID,
    language: Annotated[str, Form(max_length=32)] = '',
    prompt: Annotated[str, Form(max_length=2000)] = '',
    response_format: Annotated[Literal['json', 'verbose_json', 'text'], Form()] = 'json',
):
    if not ready:
        raise HTTPException(503, '模型正在加载。')
    if model_name not in (MODEL_ID, 'Qwen3-ASR-0.6B-hf', 'qwen3-asr-0.6b'):
        raise HTTPException(400, '未知模型，请查看 /v1/models。')
    lang = language.strip().lower()
    if lang and lang != 'auto' and lang not in languages:
        raise HTTPException(400, '不支持该语言；留空自动识别，或使用 zh、en、ja 等语言代码。')
    lang = languages.get(lang)
    if busy.locked():
        raise HTTPException(429, '正在识别另一段音频，请稍后重试。', headers={'Retry-After': '2'})
    raw = await file.read(MAX_BYTES+1)
    await file.close()
    if len(raw) > MAX_BYTES:
        raise HTTPException(413, '音频上传不能超过 16 MiB。')
    # The read above may yield; check again before acquiring the GPU slot.
    if busy.locked():
        raise HTTPException(429, '正在识别另一段音频，请稍后重试。', headers={'Retry-After': '2'})
    async with busy:
        task = asyncio.create_task(asyncio.to_thread(transcribe, raw, lang, prompt.strip() or None))
        try:
            result = await asyncio.shield(task)
        except asyncio.CancelledError:
            # A disconnected caller must not release the GPU slot before work finishes.
            try:
                await task
            except Exception:
                logging.exception('ASR request ended after its client disconnected')
            raise
        except torch.OutOfMemoryError as error:
            torch.cuda.empty_cache()
            raise HTTPException(503, 'GPU 显存不足，请等待其他 GPU 任务结束后重试。') from error
    if response_format == 'text':
        if not result['complete']:
            raise HTTPException(422, {'message': '识别达到生成上限，请缩短音频。', 'partial_text': result['text']})
        return PlainTextResponse(result['text'])
    return result
