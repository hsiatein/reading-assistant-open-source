"""Text OCR uses its own prompt/output and shares the existing serialized GPU."""
import asyncio
import base64
from contextlib import nullcontext
import io
import json
from pathlib import Path
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import httpx
from fastapi import FastAPI, HTTPException
from PIL import Image

from app.formula_ocr import FormulaOCR, MODEL, PROFILE, TEXT_PROFILE, install_formula_ocr
from tests.test_ocr_startup import server


def image_data():
    buffer=io.BytesIO()
    Image.new('RGB',(128,64),'white').save(buffer,'PNG')
    return base64.b64encode(buffer.getvalue()).decode()


class TextProxyTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.requests=[]
        self.reply={'text':'阅读助手\nHello OCR!\n$100.00', 'complete':True,
                    'profile':TEXT_PROFILE,'model':MODEL,'seconds':.4}
        self.code=200
        async def upstream(request):
            self.requests.append(request)
            if request.url.path=='/healthz':
                return httpx.Response(200,json={'ready':True,'profile':PROFILE,'text_profile':TEXT_PROFILE,
                                               'tasks':['formula','text'],'model':MODEL,'device':'GPU','busy':False})
            return httpx.Response(self.code,json=self.reply)
        self.service=FormulaOCR(Path(self.temp.name),'http://pc.test',httpx.MockTransport(upstream))

    async def asyncTearDown(self):
        await self.service.close()
        self.temp.cleanup()

    async def test_text_route_forwards_original_image_and_preserves_text_in_memory(self):
        app=FastAPI()
        def protect(request):
            if request.headers.get('x-book-assistant')!='1':raise HTTPException(403)
        install_formula_ocr(app,self.service,protect)
        data=image_data()
        with patch.object(Path,'open',side_effect=AssertionError('must not write or read image files')):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://nas.test') as client:
                status=await client.get('/_assist/ocr/status')
                self.assertTrue(status.json()['ready'])
                self.assertEqual(status.headers['cache-control'],'no-store')
                denied=await client.post('/_assist/ocr/recognize',json={'image':'data:image/png;base64,'+data})
                self.assertEqual(denied.status_code,403)
                for _ in range(2):
                    result=await client.post('/_assist/ocr/recognize',json={'image':'data:image/png;base64,'+data},headers={'X-Book-Assistant':'1'})
                    self.assertEqual(result.status_code,200)
                    self.assertEqual(result.headers['cache-control'],'no-store')
                    value=result.json()
                    self.assertEqual(value['text'],self.reply['text'])
                    self.assertNotIn('latex',value)
                    self.assertFalse(value['cached'])
                    self.assertIsNone(value['cache'])
        requests=[r for r in self.requests if r.method=='POST']
        self.assertEqual(len(requests),2)
        for request in requests:
            self.assertEqual(str(request.url),'http://pc.test/recognize/text')
            self.assertEqual(json.loads(request.content),{'image':data})
            self.assertNotIn('origin',request.headers)
        self.assertEqual(list(Path(self.temp.name).iterdir()),[])

    async def test_wrong_profile_and_formula_output_cannot_be_used_as_text(self):
        for reply in [{'text':'wrong','profile':PROFILE,'complete':True},
                      {'latex':'x','profile':TEXT_PROFILE,'complete':True},
                      {'text':'','profile':TEXT_PROFILE,'complete':True},
                      {'text':'x','profile':TEXT_PROFILE,'complete':'yes'}, []]:
            self.reply=reply
            with self.assertRaises(HTTPException) as caught:
                await self.service.recognize_text('data:image/png;base64,'+image_data())
            self.assertEqual(caught.exception.status_code,502)

    async def test_empty_partial_busy_and_invalid_inputs_are_explicit(self):
        self.reply['complete']=False
        self.assertFalse((await self.service.recognize_text('data:image/png;base64,'+image_data()))['complete'])
        async with self.service.lock:
            with self.assertRaises(HTTPException) as caught:
                await self.service.recognize_text('data:image/png;base64,'+image_data())
            self.assertEqual(caught.exception.status_code,429)
        self.code=422
        with self.assertRaises(HTTPException) as caught:
            await self.service.recognize_text('data:image/png;base64,'+image_data())
        self.assertIn('文字',caught.exception.detail)
        self.assertNotIn('公式',caught.exception.detail)
        before=len(self.requests)
        for invalid in ['https://example.test/image.png','data:image/png;base64,broken!']:
            with self.assertRaises(HTTPException):await self.service.recognize_text(invalid)
        self.assertEqual(len(self.requests),before)


class TextWorkerTests(unittest.IsolatedAsyncioTestCase):
    async def test_ordinary_text_does_not_strip_formula_or_code_delimiters(self):
        class Inputs(dict):
            def to(self,device):return self
        messages=[]
        def template(value,**options):
            messages.append(value)
            return Inputs(input_ids=SimpleNamespace(shape=(1,1)))
        decoded='```python\nprice = "$100"\n```'
        processor=SimpleNamespace(apply_chat_template=template,decode=lambda *a,**k:decoded)
        model=SimpleNamespace(generate=lambda **k:[[1,8,2]],generation_config=SimpleNamespace(eos_token_id=2))
        with patch.object(server,'processor',processor),patch.object(server,'model',model), \
                patch.object(server,'torch',SimpleNamespace(inference_mode=nullcontext)), \
                patch.object(server,'fast_decoder',None),patch.object(server,'decode_compile_config',None):
            value=server.infer(Image.new('RGB',(128,64),'white'),task='text')
            self.assertEqual(value['text'],decoded)
            self.assertEqual(value['profile'],TEXT_PROFILE)
            self.assertTrue(value['complete'])
            self.assertEqual(messages[-1][0]['content'][1]['text'],'OCR:')
            formula=server.infer(Image.new('RGB',(128,64),'white'))
            self.assertIn('latex',formula)
            self.assertEqual(messages[-1][0]['content'][1]['text'],'Formula Recognition:')

    async def test_text_http_route_uses_same_worker_without_persisting_images(self):
        data=image_data()
        server.decode_image(data)
        result={'text':'你好 OCR','complete':True,'profile':TEXT_PROFILE,'model':MODEL,'seconds':.2}
        with patch.object(server,'ready',True),patch.object(server,'infer',return_value=result) as infer, \
                patch.object(Path,'open',side_effect=AssertionError('must stay in memory')):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app),base_url='http://pc') as client:
                for _ in range(2):
                    response=await client.post('/recognize/text',json={'image':data})
                    self.assertEqual(response.status_code,200)
                    self.assertEqual(response.headers['cache-control'],'no-store')
                    self.assertEqual(response.json()['text'],'你好 OCR')
                denied=await client.post('/recognize/text',json={'image':data},headers={'Origin':'http://evil.test'})
                self.assertEqual(denied.status_code,403)
        self.assertEqual(infer.call_count,2)
        self.assertTrue(all(call.kwargs=={'task':'text'} for call in infer.call_args_list))

    async def test_text_and_formula_share_the_gpu_lock(self):
        with patch.object(server,'ready',True),patch.object(server,'infer',side_effect=AssertionError('busy')):
            async with server.busy:
                for recognize in [server.recognize,server.recognize_text]:
                    with self.assertRaises(HTTPException) as caught:
                        await recognize(server.Recognize(image='unused'))
                    self.assertEqual(caught.exception.status_code,429)

    async def test_cancelled_text_keeps_lock_until_gpu_worker_finishes(self):
        entered=threading.Event()
        release=threading.Event()
        def infer(image,**options):
            entered.set()
            if not release.wait(5):raise RuntimeError('test timeout')
            return {'text':'done'}
        with patch.object(server,'ready',True),patch.object(server,'infer',side_effect=infer):
            task=asyncio.create_task(server.recognize_text(server.Recognize(image=image_data())))
            try:
                self.assertTrue(await asyncio.to_thread(entered.wait,3))
                task.cancel()
                await asyncio.sleep(0)
                self.assertTrue(server.busy.locked())
            finally:
                release.set()
                with self.assertRaises(asyncio.CancelledError):await task
            self.assertFalse(server.busy.locked())


if __name__=='__main__':unittest.main()
