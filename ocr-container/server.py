"""Local, offline formula and text OCR. Images are processed only in memory."""
import asyncio
import base64
from contextlib import asynccontextmanager
import io
import json
import logging
import os
from pathlib import Path
import re
import time
import warnings

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from PIL import Image, ImageDraw, ImageFont, ImageOps, UnidentifiedImageError
from pydantic import BaseModel, ConfigDict, Field

MODEL = 'PaddlePaddle/PaddleOCR-VL-1.6'
REVISION = 'c5630abae1d940eafe0697512a0325494b02ab42'
PROFILE = MODEL+'@'+REVISION+':formula-v2-pad40'
TEXT_PROFILE = MODEL+'@'+REVISION+':text-v1-pad40'
SPOTTING_PROFILE = MODEL+'@'+REVISION+':spotting-v1-original-coordinates'
model = processor = torch = None
decode_compile_config = None
fast_decoder = None
pixel_preprocessor = None
prefill_planner = None
ready = False
warmup_seconds = None
busy = asyncio.Lock()
device = os.getenv('OCR_DEVICE', 'cuda')
attention = os.getenv('OCR_ATTENTION', 'sdpa')
threads = max(1, min(16, int(os.getenv('OCR_TORCH_THREADS', '1'))))
compile_decode = os.getenv('OCR_COMPILE_DECODE', '1') == '1'
fast_decode_mode = os.getenv('OCR_FAST_DECODE', 'auto').lower()
COMPILE_CACHE_LENGTH = 4096


def decode_image(encoded):
    try:
        raw = base64.b64decode(encoded, validate=True)
        if len(raw) > 8*1024*1024:
            raise ValueError('Image exceeds 8 MB')
        with warnings.catch_warnings():
            warnings.simplefilter('error', Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(raw)) as source:
                if source.format not in ('PNG', 'JPEG', 'WEBP') or source.width*source.height > 24_000_000:
                    raise ValueError('Unsupported image or dimensions')
                source.load()
                oriented = ImageOps.exif_transpose(source)
                if 'A' in oriented.getbands() or 'transparency' in oriented.info:
                    rgba = oriented.convert('RGBA')
                    white = Image.new('RGBA', rgba.size, 'white')
                    white.alpha_composite(rgba)
                    rgb = white.convert('RGB')
                else:
                    rgb = oriented.convert('RGB')
                original_size = rgb.size
                rgb.thumbnail((2400, 2400), Image.Resampling.LANCZOS)
                rgb.info['ocr_original_size'] = original_size
                return rgb
    except (ValueError, OSError, UnidentifiedImageError, Image.DecompressionBombError,
            Image.DecompressionBombWarning) as error:
        raise HTTPException(400, '请上传有效的 PNG、JPEG 或 WebP 图片（8 MB 内）。') from error


def load_model():
    global model, processor, torch, decode_compile_config, fast_decoder, pixel_preprocessor, prefill_planner
    fast_decoder = None
    pixel_preprocessor = prefill_planner = None
    import torch as t
    from transformers import AutoProcessor, AutoModelForImageTextToText, CompileConfig
    torch = t
    torch.set_num_threads(threads)
    path = os.getenv('OCR_MODEL_DIR', '/model')
    source = json.loads((Path(path)/'source.json').read_text())
    if source['revision'] != REVISION or source['model'] != MODEL:
        raise RuntimeError('Model provenance does not match the pinned OCR profile')
    if device == 'cuda' and not torch.cuda.is_available():
        raise RuntimeError('GPU unavailable; refusing silent CPU fallback')
    dtype = torch.bfloat16 if device == 'cuda' else torch.float32
    model = AutoModelForImageTextToText.from_pretrained(path, dtype=dtype,
        attn_implementation=attention, local_files_only=True, trust_remote_code=False).to(device).eval()
    processor = AutoProcessor.from_pretrained(path, local_files_only=True, trust_remote_code=False)
    decode_compile_config = CompileConfig(mode='reduce-overhead',fullgraph=False,dynamic=False) if compile_decode and device=='cuda' else None
    if device == 'cuda':
        probe = torch.ones((16,16), device=device, dtype=dtype)
        assert float((probe @ probe)[0,0]) == 16
        torch.cuda.synchronize()


def strip_delimiters(text):
    text = text.strip()
    if text.startswith('```') and text.endswith('```'):
        text = text.split('\n', 1)[-1][:-3].strip()
    for opening, closing in [('$$','$$'), ('\\[','\\]'), ('\\(','\\)'), ('$','$')]:
        if text.startswith(opening) and text.endswith(closing) and len(text) > len(opening)+len(closing):
            text = text[len(opening):-len(closing)].strip()
            break
    return text


LOC_ITEM = re.compile(r'<\|LOC_(\d+)\|>')
LOC_BLOCK = re.compile(r'<\|LOC_BEGIN\|>(.*?)<\|LOC_END\|>', re.S)
TEXT_BLOCK = re.compile(r'<\|TEXT_START\|>(.*?)<\|TEXT_END\|>', re.S)
LOC_RUN = re.compile(r'(?:<\|LOC_\d+\|>\s*){8,}')


def parse_spotting(decoded, width, height):
    """Decode official location tokens into pixels of the oriented original.

    The model emits four corners in the 0..1000 coordinate space. Both the
    tagged TEXT/LOC format and the official plain-text/LOC fallback are accepted.
    Invalid/truncated regions are explicitly reported, keeping text and geometry
    paired rather than manufacturing a box for a text-only result.
    """
    tagged = '<|LOC_BEGIN|>' in decoded
    matches = list((LOC_BLOCK if tagged else LOC_RUN).finditer(decoded))
    regions, invalid, previous = [], 0, 0
    for match in matches:
        prefix = decoded[previous:match.start()]
        previous = match.end()
        texts = TEXT_BLOCK.findall(prefix)
        text = texts[0].strip() if len(texts) == 1 else prefix.strip()
        coordinates = match.group(1) if tagged else match.group(0)
        values = [int(value) for value in LOC_ITEM.findall(coordinates)]
        # Only location markers and whitespace may occur inside a location block.
        rest = LOC_ITEM.sub('', coordinates).strip()
        if (len(texts) > 1 or not text or '<|' in text or rest or len(values) != 8
                or any(value > 1000 for value in values)):
            invalid += 1
            continue
        poly = [[round(values[j]*width/1000, 3), round(values[j+1]*height/1000, 3)]
                for j in range(0, 8, 2)]
        area = abs(sum(poly[j][0]*poly[(j+1)%4][1]-poly[(j+1)%4][0]*poly[j][1]
                       for j in range(4)))
        if area <= 0:
            invalid += 1
            continue
        regions.append((text, poly))
    tail = decoded[previous:].strip()
    if tail:
        invalid += max(1, tail.count('<|LOC_BEGIN|>'), tail.count('<|TEXT_START|>'))
    if not regions:
        raise HTTPException(422, '文字定位结果为空或格式不完整，请裁剪到文字附近后重试。')
    texts = [text for text, _ in regions]
    joined = '\n'.join(texts)
    if len(joined) > 24000:
        raise HTTPException(422, '文字定位结果超出输出上限，请缩小图片范围后重试。')
    return {'text':joined, 'rec_texts':texts, 'rec_polys':[poly for _, poly in regions],
            'width':width, 'height':height, 'coordinate_space':'exif_oriented_pixels',
            'unparsed_regions':invalid,
            'warnings':['部分定位结果格式不完整，已返回成功解析的区域。'] if invalid else []}


def infer(image, *, task='formula', max_new_tokens=2048, max_time=90):
    prompt = {'formula':'Formula Recognition:', 'text':'OCR:', 'spotting':'Spotting:'}[task]
    started = time.monotonic()
    original_size = image.info.get('ocr_original_size', image.size)
    if task == 'spotting':
        # Follow the official Spotting preprocessing, retaining the original
        # normalized frame (no extra border to shift the predicted coordinates).
        if image.width < 1500 and image.height < 1500:
            image = image.resize((image.width*2, image.height*2), Image.Resampling.LANCZOS)
        max_pixels = 2048*28*28
    else:
        # A fixed white margin helps retain the two-dimensional formula layout.
        image = ImageOps.expand(image, 40, 'white')
        max_pixels = 1280*28*28
    messages = [{'role':'user','content':[{'type':'image','image':image},
        {'type':'text','text':prompt}]}]
    image_options = {'size':{'shortest_edge':112896, 'longest_edge':max_pixels}}
    if pixel_preprocessor is not None:
        image_options.update(do_rescale=False, do_normalize=False)
    inputs = processor.apply_chat_template(messages, add_generation_prompt=True, tokenize=True,
        return_dict=True, return_tensors='pt',
        processor_kwargs={'images_kwargs':image_options})
    options=generation_options(int(inputs['input_ids'].shape[-1]),max_new_tokens,max_time)
    use_fast = fast_decoder is not None and fast_decoder.supports(int(inputs['input_ids'].shape[-1]),max_new_tokens)
    context = prefill_planner(model, inputs) if use_fast and prefill_planner is not None else None
    if pixel_preprocessor is not None:
        inputs, pinned_pixels = pixel_preprocessor.upload(inputs)
    else:
        inputs = inputs.to(device)
    prepared = time.monotonic()
    if use_fast:
        extra = {'prefill_context':context} if context is not None else {}
        generated = fast_decoder.generate_tokens(inputs,max_new_tokens=max_new_tokens,max_time=max_time,**extra)
    else:
        if fast_decoder is not None:
            options = dict(max_new_tokens=max_new_tokens,max_time=max_time,
                           do_sample=False,use_cache=True,disable_compile=True)
        with torch.inference_mode():
            output = model.generate(**inputs, **options)
        generated = output[0][inputs['input_ids'].shape[-1]:]
    eos = model.generation_config.eos_token_id
    eos = [eos] if isinstance(eos, int) else (eos or [])
    complete = bool(len(generated) and int(generated[-1]) in eos)
    generated_at = time.monotonic()
    if task == 'spotting':
        # Location markers are special tokens. Preserve them, removing only EOS.
        decoded = processor.decode(generated[:-1] if complete else generated, skip_special_tokens=False)
        content = parse_spotting(decoded, *original_size)
        complete = complete and content['unparsed_regions'] == 0
        profile = SPOTTING_PROFILE
    else:
        decoded = processor.decode(generated, skip_special_tokens=True)
        text = strip_delimiters(decoded) if task == 'formula' else decoded.strip()
        if not text:
            raise HTTPException(422, '未识别出公式，请裁剪到公式附近后重试。' if task == 'formula' else '未识别出文字，请裁剪到文字附近后重试。')
        content = {'latex' if task == 'formula' else 'text':text[:24000]}
        complete = complete and len(text)<=24000
        profile = PROFILE if task == 'formula' else TEXT_PROFILE
    finished = time.monotonic()
    return {**content, 'complete':complete,
            'seconds':round(finished-started, 3), 'model':MODEL, 'profile':profile,
            'metrics':{'preprocess_ms':round((prepared-started)*1000,2),
                       'generation_ms':round((generated_at-prepared)*1000,2),
                       'postprocess_ms':round((finished-generated_at)*1000,2),
                       'input_tokens':int(inputs['input_ids'].shape[-1]),
                       'output_tokens':len(generated),'attention':attention,'threads':threads,
                       'pixel_preprocessing':'uint8-lut' if pixel_preprocessor is not None else 'processor',
                       'prefill':'cpu-geometry' if context is not None else 'transformers',
                       'compiled_decode':use_fast or 'compile_config' in options,
                       'decode_engine':'rocm-kernels-v1' if use_fast else 'transformers'}}


def generation_options(input_tokens,max_new_tokens,max_time):
    options=dict(max_new_tokens=max_new_tokens,max_time=max_time,do_sample=False,use_cache=True)
    if decode_compile_config is not None and input_tokens+max_new_tokens<=COMPILE_CACHE_LENGTH:
        # A fixed capacity lets all supported screenshot sizes reuse the same
        # compiled decoder shape. KV tensors belong to this generation only.
        options.update(cache_implementation='static',max_cache_len=COMPILE_CACHE_LENGTH,
                       compile_config=decode_compile_config)
    else:
        # Unexpected larger inputs must not trigger a new compilation while the
        # reader waits. Use the original dynamic path, keeping the output limit.
        options['disable_compile']=True
    return options


def warm_model():
    global fast_decoder, pixel_preprocessor, prefill_planner
    # Exercise the image encoder, prompt prefill and cached token decoding before
    # accepting requests. A small matmul alone does not initialize these paths.
    image = Image.new('RGB', (256,128), 'white')
    ImageDraw.Draw(image).text((24,42), 'x + y = 2', fill='black',
                               font=ImageFont.load_default(size=32))
    started = time.monotonic()
    # reduce-overhead compilation includes graph capture/replay after the first
    # call. Finish all three passes before publishing ready=true.
    for _ in range(3 if decode_compile_config is not None else 1):
        infer(image, max_new_tokens=16, max_time=300)
    if fast_decoder is None and fast_decode_enabled():
        from fast_decode import GraphDecoder
        from fast_vision import install as install_vision
        install_vision(model)
        candidate = GraphDecoder(model)
        candidate.warm()
        fast_decoder = candidate
        if os.getenv('OCR_EXACT_PREPROCESS','1') == '1':
            from fast_preprocess import PixelPreprocessor
            pixel_preprocessor = PixelPreprocessor(processor)
        if os.getenv('OCR_FAST_PREFILL','1') == '1':
            from fast_prefill import plan
            prefill_planner = plan
        # Exercise image prefill and deferred host transfers as well as graphs.
        for _ in range(2):
            infer(image,max_new_tokens=16,max_time=300)
    # Prepare the text prompt as well before reporting either endpoint ready.
    infer(image,task='text',max_new_tokens=16,max_time=300)
    infer(image,task='spotting',max_new_tokens=64,max_time=300)
    if device == 'cuda':
        torch.cuda.synchronize()
    seconds = round(time.monotonic()-started, 3)
    logging.getLogger('uvicorn.error').info('OCR inference warmup completed in %.3f seconds', seconds)
    return seconds


def fast_decode_enabled():
    if fast_decode_mode not in ('0','1','auto'):
        raise RuntimeError('OCR_FAST_DECODE must be auto, 0 or 1')
    if fast_decode_mode == '0' or device != 'cuda' or torch is None:
        return False
    supported = bool(torch.version.hip) and '7900 XTX' in torch.cuda.get_device_name()
    if fast_decode_mode == '1' and not supported:
        raise RuntimeError('Fast OCR kernels are validated for ROCm on RX 7900 XTX; use OCR_FAST_DECODE=0 elsewhere')
    return supported


@asynccontextmanager
async def lifespan(app):
    global ready, warmup_seconds
    ready = False
    warmup_seconds = None
    await asyncio.to_thread(load_model)
    warmup_seconds = await asyncio.to_thread(warm_model)
    ready = True
    try:
        yield
    finally:
        ready = False


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)


@app.middleware('http')
async def limit(request: Request, call_next):
    if request.method == 'POST':
        # Reject browser-origin cross-site calls to this backend-only service.
        if request.headers.get('origin') or request.headers.get('sec-fetch-site') == 'cross-site':
            return JSONResponse({'detail':'Use the assistant proxy.'}, 403)
        chunks=[];size=0
        async for chunk in request.stream():
            size+=len(chunk)
            if size>12*1024*1024:
                return JSONResponse({'detail':'Image too large'}, 413)
            chunks.append(chunk)
        request._body=b''.join(chunks)
    response = await call_next(request)
    if request.url.path in ('/recognize','/recognize/text','/recognize/spotting'):response.headers['Cache-Control']='no-store'
    return response


@app.get('/healthz')
async def health():
    return JSONResponse({'ready':ready, 'busy':busy.locked(), 'model':MODEL, 'profile':PROFILE,
        'text_profile':TEXT_PROFILE, 'spotting_profile':SPOTTING_PROFILE,
        'tasks':['formula','text','spotting'],
        'warmup_seconds':warmup_seconds,
        'attention':attention, 'threads':threads, 'compiled_decode':decode_compile_config is not None,
        'fast_decode':fast_decoder is not None,
        'decode_graph_capacities':list(getattr(fast_decoder,'graph_capacities',())),
        'pixel_preprocessing':'uint8-lut' if pixel_preprocessor is not None else 'processor',
        'prefill':'cpu-geometry' if prefill_planner is not None else 'transformers',
        'decode_engine':'rocm-kernels-v1' if fast_decoder is not None else 'transformers',
        'result_cache':False,
        'device':torch.cuda.get_device_name() if torch and device=='cuda' else device},
        status_code=200 if ready else 503)


class Recognize(BaseModel):
    model_config=ConfigDict(extra='forbid')
    image: str=Field(min_length=1, max_length=12*1024*1024)


class TextRecognize(Recognize):
    coordinates: bool = Field(default=False, strict=True)


@app.post('/recognize')
async def recognize(body: Recognize):
    return await run_recognition(body)


@app.post('/recognize/text')
async def recognize_text(body: TextRecognize):
    return await run_recognition(body,task='spotting' if getattr(body, 'coordinates', False) else 'text')


@app.post('/recognize/spotting')
async def recognize_spotting(body: Recognize):
    return await run_recognition(body,task='spotting')


async def run_recognition(body: Recognize, *, task='formula'):
    started = time.monotonic()
    if not ready:
        raise HTTPException(503, '模型正在加载。')
    if busy.locked():
        raise HTTPException(429, '正在识别另一张图片，请稍后重试。')
    async with busy:
        image = await asyncio.to_thread(decode_image, body.image)
        worker = asyncio.create_task(asyncio.to_thread(infer, image, **({'task':task} if task != 'formula' else {})))
        try:
            result = await asyncio.shield(worker)
        except asyncio.CancelledError:
            # Keep the GPU lock until the worker stops, even if a caller disconnects.
            await worker
            raise
        except HTTPException:
            raise
        except Exception as error:
            logging.exception('OCR inference failed')
            raise HTTPException(503, 'OCR 识别失败，请查看 OCR 容器日志。') from error
        return {**result, 'cached':False,
                'request_seconds':round(time.monotonic()-started,4)}
