"""Stateless NAS proxy; image processing and inference only run on the PC."""
import asyncio
import base64
import math
import os
from pathlib import Path
import time

import httpx
from fastapi import HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, ConfigDict, Field

MODEL = 'PaddlePaddle/PaddleOCR-VL-1.6'
PROFILE = MODEL+'@c5630abae1d940eafe0697512a0325494b02ab42:formula-v2-pad40'
TEXT_PROFILE = MODEL+'@c5630abae1d940eafe0697512a0325494b02ab42:text-v1-pad40'
SPOTTING_PROFILE = MODEL+'@c5630abae1d940eafe0697512a0325494b02ab42:spotting-v1-original-coordinates'


def valid_spotting(value):
    """Validate geometry on the NAS without decoding the image a second time."""
    width, height = value.get('width'), value.get('height')
    if (type(width) is not int or type(height) is not int or width <= 0 or height <= 0
            or width*height > 24_000_000 or value.get('coordinate_space') != 'exif_oriented_pixels'):
        return False
    texts, polys = value.get('rec_texts'), value.get('rec_polys')
    if not isinstance(texts, list) or not isinstance(polys, list) or not 0 < len(texts) == len(polys) <= 256:
        return False
    if any(not isinstance(text, str) or not text for text in texts) or '\n'.join(texts) != value['text']:
        return False
    for poly in polys:
        if not isinstance(poly, list) or len(poly) != 4:
            return False
        for point in poly:
            if not isinstance(point, list) or len(point) != 2:
                return False
            if any(type(c) not in (int, float) or not math.isfinite(c) or not 0 <= c <= limit
                   for c, limit in zip(point, (width, height))):
                return False
        area = abs(sum(poly[j][0]*poly[(j+1)%4][1]-poly[(j+1)%4][0]*poly[j][1]
                       for j in range(4)))
        if area <= 0:
            return False
    warnings, unparsed = value.get('warnings'), value.get('unparsed_regions')
    return (isinstance(warnings, list) and len(warnings) <= 8
            and all(isinstance(warning, str) and 0 < len(warning) <= 500 for warning in warnings)
            and type(unparsed) is int and 0 <= unparsed <= 4096
            and (unparsed == 0 or (warnings and not value['complete'])))


def image_payload(data_url):
    if not isinstance(data_url, str) or not data_url.startswith(tuple(
            'data:image/'+kind+';base64,' for kind in ('png','jpeg','webp'))):
        raise ValueError('仅支持 PNG、JPEG、WebP 图片。')
    if len(data_url)>12*1024*1024:
        raise ValueError('图片请控制在 8 MB 内。')
    encoded=data_url.split(',',1)[1]
    raw = base64.b64decode(encoded, validate=True)
    if len(raw)>8*1024*1024:
        raise ValueError('图片请控制在 8 MB 内。')
    if not raw:raise ValueError('图片内容为空。')
    # Keep the original bytes. The PC performs the complete image validation,
    # EXIF correction, alpha composition and resize once, in memory.
    return encoded


class FormulaOCR:
    def __init__(self, data: Path, url=None, transport=None):
        self.url=(os.getenv('ASSIST_OCR_URL','') if url is None else url).rstrip('/')
        self.client=httpx.AsyncClient(trust_env=False,follow_redirects=False,transport=transport,
                                      timeout=130,limits=httpx.Limits(max_connections=4,max_keepalive_connections=2,keepalive_expiry=30))
        self.lock=asyncio.Lock()

    async def close(self):
        await self.client.aclose()

    async def request(self, path, body=None):
        if not self.url:
            raise HTTPException(503, '尚未配置 OCR 服务；请设置服务器的 ASSIST_OCR_URL。')
        text_task = path in ('/recognize/text', '/recognize/spotting')
        try:
            response=await self.client.request('POST' if body else 'GET', self.url+path,
                                               json=body,timeout=130 if body else 4)
            if response.status_code==429:
                raise HTTPException(429, 'OCR 正忙，请稍后重试。')
            if response.status_code==422:
                if path == '/recognize/spotting':
                    raise HTTPException(422, '文字定位结果为空或格式不完整，请裁剪到文字附近后重试。')
                raise HTTPException(422, '未识别出文字，请裁剪到文字附近后重试。' if text_task else '未识别出公式，请裁剪到公式附近后重试。')
            if response.status_code in (400,413):
                raise HTTPException(400, '请上传有效的 PNG、JPEG 或 WebP 图片（8 MB、2400 万像素内）。')
            response.raise_for_status()
            return response.json()
        except (httpx.HTTPError, ValueError) as error:
            raise HTTPException(503, '电脑上的 OCR 暂不可用，请检查 Docker 容器。') from error

    async def status(self):
        try:
            value=await self.request('/healthz')
            if value.get('profile')!=PROFILE:
                return {'ready':False, 'detail':'OCR 模型版本与助手不一致，请更新服务。', 'model':MODEL}
            return {key:value.get(key) for key in ('ready','model','device','busy')}
        except HTTPException as error:
            return {'ready':False, 'detail':error.detail, 'model':MODEL}

    async def text_status(self):
        try:
            value=await self.request('/healthz')
            if value.get('text_profile')!=TEXT_PROFILE or 'text' not in value.get('tasks',[]):
                return {'ready':False, 'detail':'普通 OCR 接口尚未就绪，请更新电脑 OCR 服务。', 'model':MODEL}
            return {**{key:value.get(key) for key in ('ready','model','device','busy')}, 'profile':TEXT_PROFILE,
                    'coordinates':value.get('spotting_profile') == SPOTTING_PROFILE and 'spotting' in value.get('tasks', [])}
        except HTTPException as error:
            return {'ready':False, 'detail':error.detail, 'model':MODEL}

    async def spotting_status(self):
        try:
            value=await self.request('/healthz')
            if value.get('spotting_profile') != SPOTTING_PROFILE or 'spotting' not in value.get('tasks', []):
                return {'ready':False, 'detail':'文字定位接口待更新，请更新电脑 OCR 服务。', 'model':MODEL}
            return {**{key:value.get(key) for key in ('ready','model','device','busy')}, 'profile':SPOTTING_PROFILE}
        except HTTPException as error:
            return {'ready':False, 'detail':error.detail, 'model':MODEL}

    async def recognize_text(self, data_url, *, coordinates=False):
        return await self.recognize(data_url,task='spotting' if coordinates else 'text')

    async def recognize_spotting(self, data_url):
        return await self.recognize(data_url,task='spotting')

    async def recognize(self, data_url, *, task='formula'):
        profile, field, path = {'text':(TEXT_PROFILE, 'text', '/recognize/text'),
                               'formula':(PROFILE, 'latex', '/recognize'),
                               'spotting':(SPOTTING_PROFILE, 'text', '/recognize/spotting')}[task]
        started=time.monotonic()
        if self.lock.locked():
            raise HTTPException(429, '正在识别另一张图片，请稍后重试。')
        try:
            encoded=image_payload(data_url)
        except (ValueError, TypeError) as error:
            raise HTTPException(400, str(error)) from error
        validated=time.monotonic()
        async with self.lock:
            upstream_started=time.monotonic()
            value=await self.request(path, {'image':encoded})
            upstream_ms=round((time.monotonic()-upstream_started)*1000,2)
            if (not isinstance(value,dict) or value.get('profile')!=profile or not isinstance(value.get(field),str)
                    or not 0<len(value[field])<=24000 or not isinstance(value.get('complete'),bool)):
                raise HTTPException(502, 'OCR 返回内容无效或模型版本不一致。')
            result={key:value.get(key) for key in (field,'complete','seconds','model','profile')}
            if task == 'spotting':
                if not valid_spotting(value):
                    raise HTTPException(502, 'OCR 文字与坐标格式校验失败，请更新服务后重试。')
                result.update({key:value[key] for key in ('rec_texts','rec_polys','width','height',
                                                         'coordinate_space','unparsed_regions','warnings')})
            return {**result, 'cached':False, 'cache':None,
                    'request_seconds':round(time.monotonic()-started,4),
                    'proxy_metrics':{'validate_ms':round((validated-started)*1000,2),'upstream_ms':upstream_ms}}


class ImageRequest(BaseModel):
    model_config=ConfigDict(extra='forbid')
    image: str=Field(min_length=1, max_length=12*1024*1024)


class TextImageRequest(ImageRequest):
    coordinates: bool = Field(default=False, strict=True)


def install_formula_ocr(app, service, protect):
    @app.get('/_assist/assets/formula-ocr/{name}')
    async def converter_asset(name: str):
        root=Path(__file__).resolve().parent
        if name=='converter-worker-v1.js':
            return FileResponse(root/'formula-converter-worker.js',media_type='text/javascript',headers={'Cache-Control':'no-cache'})
        if name=='tex2typst-0.6.2.min.js':
            return FileResponse(root/'vendor/formula-converter'/name,media_type='text/javascript',headers={'Cache-Control':'public, max-age=31536000, immutable'})
        if name=='html2canvas-1.4.1.min.js':
            return FileResponse(root/'vendor/formula-capture'/name,media_type='text/javascript',headers={'Cache-Control':'public, max-age=31536000, immutable'})
        raise HTTPException(404)

    @app.get('/_assist/formula-ocr/status')
    async def status():
        return await service.status()

    @app.post('/_assist/formula-ocr/recognize')
    async def recognize(body: ImageRequest, request: Request):
        protect(request)
        return JSONResponse(await service.recognize(body.image),headers={'Cache-Control':'no-store'})

    @app.get('/_assist/ocr/status')
    async def text_status():
        return JSONResponse(await service.text_status(),headers={'Cache-Control':'no-store'})

    @app.post('/_assist/ocr/recognize')
    async def recognize_text(body: TextImageRequest, request: Request):
        protect(request)
        return JSONResponse(await service.recognize_text(body.image, coordinates=body.coordinates),headers={'Cache-Control':'no-store'})

    @app.get('/_assist/ocr/spotting/status')
    async def spotting_status():
        return JSONResponse(await service.spotting_status(),headers={'Cache-Control':'no-store'})

    @app.post('/_assist/ocr/spotting')
    async def recognize_spotting(body: ImageRequest, request: Request):
        protect(request)
        return JSONResponse(await service.recognize_spotting(body.image),headers={'Cache-Control':'no-store'})
