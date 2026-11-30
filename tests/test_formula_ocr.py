import asyncio
import base64
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import httpx
from fastapi import FastAPI, HTTPException
from PIL import Image
from app.formula_ocr import FormulaOCR, MODEL, PROFILE, install_formula_ocr, image_payload


def image_url(color='white', fmt='PNG', mode='RGB'):
    out=io.BytesIO();Image.new(mode,(64,32),color).save(out,fmt)
    return 'data:image/'+('jpeg' if fmt=='JPEG' else 'png')+';base64,'+base64.b64encode(out.getvalue()).decode()


class OCRTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.calls=[];self.reply=200;self.complete=True
        async def upstream(request):
            self.calls.append(request)
            if request.url.path=='/healthz':
                return httpx.Response(200,json={'ready':True,'profile':PROFILE,'model':MODEL,'device':'test GPU'})
            if self.reply!=200:return httpx.Response(self.reply,text='private upstream diagnostic')
            return httpx.Response(200,json={'latex':r'\frac{1}{2}', 'complete':self.complete,
                'seconds':1.2,'model':MODEL,'profile':PROFILE})
        self.service=FormulaOCR(Path(self.tmp.name),'http://pc.test', httpx.MockTransport(upstream))

    async def asyncTearDown(self):
        await self.service.close();self.tmp.cleanup()

    async def test_status_and_valid_image_only_go_to_fixed_backend(self):
        self.assertTrue((await self.service.status())['ready'])
        result=await self.service.recognize(image_url())
        self.assertEqual(result['latex'],r'\frac{1}{2}')
        body=json.loads(self.calls[-1].content)
        self.assertEqual(set(body),{'image'})
        self.assertEqual(self.calls[-1].url.host,'pc.test')
        self.assertNotIn('origin',self.calls[-1].headers)

    async def test_repeated_images_always_infer_without_opening_or_writing_files(self):
        with patch.object(Path,'open',side_effect=AssertionError('no files')):
            for _ in range(2):
                result=await self.service.recognize(image_url())
                self.assertFalse(result['cached']);self.assertIsNone(result['cache'])
        self.assertEqual(len(self.calls),2)
        self.assertEqual(list(Path(self.tmp.name).iterdir()),[])

    async def test_partial_output_is_marked_and_never_saved(self):
        self.complete=False
        for _ in range(2):self.assertFalse((await self.service.recognize(image_url()))['complete'])
        self.assertEqual(len(self.calls),2)

    async def test_actual_request_time_is_separate_from_model_time(self):
        first=await self.service.recognize(image_url())
        self.assertEqual(first['seconds'],1.2)
        self.assertLess(first['request_seconds'],1)
        self.assertGreaterEqual(first['proxy_metrics']['upstream_ms'],0)
        self.assertGreaterEqual(first['proxy_metrics']['validate_ms'],0)
        self.assertEqual(len(self.calls),1)

    async def test_original_jpeg_bytes_pass_through_without_image_decode_or_reencode(self):
        data=image_url(fmt='JPEG')
        with patch.object(Image,'open',side_effect=AssertionError('NAS must not decode')):
            await self.service.recognize(data)
        self.assertEqual(json.loads(self.calls[-1].content)['image'],data.split(',',1)[1])

    async def test_offline_pc_does_not_return_a_previous_recognition(self):
        await self.service.recognize(image_url())
        self.service.url=''
        with self.assertRaises(HTTPException) as caught:await self.service.recognize(image_url())
        self.assertEqual(caught.exception.status_code,503)
        self.assertEqual(len(self.calls),1)

    async def test_pc_invalid_image_is_a_client_error_not_an_outage(self):
        self.reply=400
        with self.assertRaises(HTTPException) as caught:await self.service.recognize(image_url())
        self.assertEqual(caught.exception.status_code,400)
        self.assertNotIn('private',str(caught.exception.detail))

    async def test_invalid_envelopes_never_call_upstream(self):
        for invalid in [None,'https://example.org/image.png','data:image/svg+xml;base64,AA==', 'data:image/png;base64,bad!','data:image/png;base64,']:
            with self.assertRaises(HTTPException):await self.service.recognize(invalid)
        self.assertFalse(self.calls)
        with self.assertRaises(ValueError):image_payload('data:image/png;base64,'+base64.b64encode(b'a'*(8*1024*1024+1)).decode())

    async def test_busy_and_unavailable_never_persist_error_as_latex(self):
        async with self.service.lock:
            with self.assertRaises(HTTPException) as caught:await self.service.recognize(image_url())
            self.assertEqual(caught.exception.status_code,429)
        self.reply=500
        with self.assertRaises(HTTPException) as caught:await self.service.recognize(image_url())
        self.assertEqual(caught.exception.status_code,503)
        self.assertNotIn('private',str(caught.exception.detail))
        self.assertEqual(list(Path(self.tmp.name).iterdir()),[])

    async def test_mutation_requires_assistant_header(self):
        app=FastAPI()
        def protect(request):
            if request.headers.get('x-book-assistant')!='1':raise HTTPException(403)
        install_formula_ocr(app,self.service,protect)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://nas.test') as client:
            for asset in ['converter-worker-v1.js','tex2typst-0.6.2.min.js','html2canvas-1.4.1.min.js']:
                static=await client.get('/_assist/assets/formula-ocr/'+asset)
                self.assertEqual(static.status_code,200)
                self.assertIn('javascript',static.headers['content-type'])
            self.assertEqual((await client.get('/_assist/assets/formula-ocr/formula_ocr.py')).status_code,404)
            self.assertEqual((await client.post('/_assist/formula-ocr/recognize',json={'image':image_url()})).status_code,403)
            response=await client.post('/_assist/formula-ocr/recognize',json={'image':image_url()},headers={'X-Book-Assistant':'1'})
            self.assertEqual(response.status_code,200)
            self.assertEqual(response.headers['cache-control'],'no-store')


if __name__=='__main__':unittest.main()
