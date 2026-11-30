"""Spotting geometry, prompt selection, stateless requests and NAS validation."""
import asyncio
import base64
from copy import deepcopy
from contextlib import nullcontext
import io
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import httpx
from fastapi import FastAPI, HTTPException
from PIL import Image

from app.formula_ocr import FormulaOCR, MODEL, SPOTTING_PROFILE, install_formula_ocr
from tests.test_ocr_startup import server


def loc(values=(100, 200, 500, 200, 500, 400, 100, 400)):
    return ''.join(f'<|LOC_{value}|>' for value in values)


def region(text='Hello OCR', values=(100, 200, 500, 200, 500, 400, 100, 400)):
    return '<|TEXT_START|>'+text+'<|TEXT_END|><|LOC_BEGIN|>'+loc(values)+'<|LOC_END|>'


def encoded(size=(128, 64), exif=None):
    image = Image.new('RGB', size, 'white')
    buffer = io.BytesIO()
    image.save(buffer, 'JPEG' if exif else 'PNG', **({'exif':exif} if exif else {}))
    return base64.b64encode(buffer.getvalue()).decode()


class GeometryTests(unittest.TestCase):
    def test_tagged_regions_map_to_original_pixel_frame_and_keep_order(self):
        result = server.parse_spotting(region('你好')+'\n'+region('$100.00'), 2000, 1000)
        self.assertEqual(result['rec_texts'], ['你好', '$100.00'])
        self.assertEqual(result['text'], '你好\n$100.00')
        self.assertEqual(result['rec_polys'][0], [[200,200], [1000,200], [1000,400], [200,400]])
        self.assertEqual(result['unparsed_regions'], 0)
        self.assertEqual(result['warnings'], [])

    def test_plain_text_location_format_is_supported(self):
        result = server.parse_spotting('First line'+loc()+'\nSecond line'+loc(), 500, 200)
        self.assertEqual(result['rec_texts'], ['First line', 'Second line'])
        self.assertEqual(result['rec_polys'][0], [[50,40], [250,40], [250,80], [50,80]])

    def test_invalid_geometry_and_truncated_region_are_explicit(self):
        for broken in [region('bad', (1001,200,500,200,500,400,100,400)),
                       region('bad', (100,200,100,200,100,200,100,200)),
                       '<|TEXT_START|>truncated<|TEXT_END|><|LOC_BEGIN|>'+loc()[:30],
                       '<|TEXT_START|>bad<|TEXT_END|><|LOC_BEGIN|><|LOC_1|><|LOC_END|>']:
            with self.subTest(broken=broken):
                result = server.parse_spotting(region('good')+broken, 500, 200)
                self.assertEqual(result['rec_texts'], ['good'])
                self.assertGreater(result['unparsed_regions'], 0)
                self.assertTrue(result['warnings'])
                with self.assertRaises(HTTPException) as caught:
                    server.parse_spotting(broken, 500, 200)
                self.assertEqual(caught.exception.status_code, 422)

    def test_unpaired_text_and_missing_coordinates_fail_instead_of_inventing_boxes(self):
        for value in ['Hello OCR', '', '<|TEXT_START|>one<|TEXT_END|>'+region('two')]:
            with self.assertRaises(HTTPException):
                server.parse_spotting(value, 500, 200)

    def test_decode_preserves_size_before_thumbnail_and_exif_orientation(self):
        self.assertEqual(server.decode_image(encoded((3000,1000))).info['ocr_original_size'], (3000,1000))
        exif = Image.Exif()
        exif[274] = 6
        image = server.decode_image(encoded((128,64), exif))
        self.assertEqual(image.size, (64,128))
        self.assertEqual(image.info['ocr_original_size'], (64,128))


class InferenceTests(unittest.TestCase):
    def setup_inference(self, decoded, *, eos=True, fast=True):
        self.messages, self.decode_options = [], []
        class Inputs(dict):
            def to(self, device):return self
        def template(messages, **kwargs):
            self.messages.append((messages, kwargs))
            return Inputs(input_ids=SimpleNamespace(shape=(1,128)))
        def decode(tokens, **kwargs):
            self.decode_options.append((tokens, kwargs))
            return decoded
        tokens = [17,18,2 if eos else 19]
        generate = lambda **kwargs:[[0]*128+tokens]
        decoder = SimpleNamespace(supports=lambda *args:fast, generate_tokens=lambda *args,**kwargs:tokens)
        return (patch.object(server,'processor',SimpleNamespace(apply_chat_template=template,decode=decode)),
                patch.object(server,'model',SimpleNamespace(generate=generate,generation_config=SimpleNamespace(eos_token_id=2))),
                patch.object(server,'torch',SimpleNamespace(inference_mode=nullcontext)),
                patch.object(server,'fast_decoder',decoder),patch.object(server,'decode_compile_config',None))

    def infer(self, decoded, image=None, **kwargs):
        patches = self.setup_inference(decoded, **kwargs)
        with patches[0], patches[1], patches[2], patches[3], patches[4]:
            return server.infer(image or Image.new('RGB',(500,200)), task='spotting')

    def test_native_prompt_keeps_location_tokens_and_uses_existing_fast_engine(self):
        result = self.infer(region())
        messages, options = self.messages[0]
        self.assertEqual(messages[0]['content'][1]['text'], 'Spotting:')
        self.assertEqual(messages[0]['content'][0]['image'].size, (1000,400))
        self.assertEqual(options['processor_kwargs']['images_kwargs']['size']['longest_edge'], 2048*28*28)
        self.assertEqual(self.decode_options, [([17,18], {'skip_special_tokens':False})])
        self.assertEqual(result['profile'], SPOTTING_PROFILE)
        self.assertEqual(result['metrics']['decode_engine'], 'rocm-kernels-v1')
        self.assertTrue(result['complete'])

    def test_large_frame_coordinates_use_pre_thumbnail_dimensions(self):
        image = server.decode_image(encoded((3000,1000)))
        result = self.infer(region(), image)
        self.assertEqual((result['width'],result['height']), (3000,1000))
        self.assertEqual(result['rec_polys'][0][0], [300,200])
        self.assertEqual(self.messages[0][0][0]['content'][0]['image'].size, (2400,800))

    def test_incomplete_generation_returns_partial_coordinates_with_complete_false(self):
        result = self.infer(region()+'<|TEXT_START|>more', eos=False)
        self.assertFalse(result['complete'])
        self.assertTrue(result['warnings'])
        self.assertEqual(self.decode_options[0][0], [17,18,19])

    def test_native_fallback_keeps_coordinates(self):
        result = self.infer(region(), fast=False)
        self.assertEqual(result['metrics']['decode_engine'], 'transformers')
        self.assertEqual(result['rec_texts'], ['Hello OCR'])

    def test_geometry_is_planned_before_uint8_upload_and_passed_only_to_fast_decoder(self):
        for fast in (True, False):
            events = []
            context = object()
            def plan(model, cpu):
                events.append('plan')
                return context
            def upload(cpu):
                events.append('upload')
                return cpu, object()
            patches = self.setup_inference(region(), fast=fast)
            with patches[0], patches[1], patches[2], patches[3], patches[4], \
                    patch.object(server,'pixel_preprocessor',SimpleNamespace(upload=upload)), \
                    patch.object(server,'prefill_planner',plan):
                with patch.object(server.fast_decoder,'generate_tokens',return_value=[17,18,2]) as generate:
                    result = server.infer(Image.new('RGB',(500,200)),task='spotting')
                    self.assertEqual(events,['plan','upload'] if fast else ['upload'])
                    if fast:self.assertIs(generate.call_args.kwargs['prefill_context'],context)
                    else:generate.assert_not_called()
            options = self.messages[0][1]['processor_kwargs']['images_kwargs']
            self.assertFalse(options['do_rescale'])
            self.assertFalse(options['do_normalize'])
            self.assertEqual(result['metrics']['pixel_preprocessing'],'uint8-lut')
            self.assertEqual(result['metrics']['prefill'],'cpu-geometry' if fast else 'transformers')
            self.assertEqual(result['rec_texts'],['Hello OCR'])

    def test_unsupported_geometry_keeps_original_prefill(self):
        patches = self.setup_inference(region())
        with patches[0], patches[1], patches[2], patches[3], patches[4], \
                patch.object(server,'prefill_planner',lambda *args:None), \
                patch.object(server.fast_decoder,'generate_tokens',return_value=[17,18,2]) as generate:
            result=server.infer(Image.new('RGB',(500,200)),task='spotting')
            self.assertNotIn('prefill_context',generate.call_args.kwargs)
            self.assertEqual(result['metrics']['prefill'],'transformers')


class SpottingProxyTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.calls = []
        self.reply = {**server.parse_spotting(region(), 500,200), 'complete':True,
                      'profile':SPOTTING_PROFILE, 'seconds':.4, 'model':MODEL}
        async def upstream(request):
            self.calls.append(request)
            if request.url.path == '/healthz':
                return httpx.Response(200,json={'ready':True,'spotting_profile':SPOTTING_PROFILE,
                                               'tasks':['formula','text','spotting'],'model':MODEL})
            return httpx.Response(200,content=json.dumps(self.reply),headers={'Content-Type':'application/json'})
        self.service = FormulaOCR(Path(self.temp.name),'http://pc.test',httpx.MockTransport(upstream))

    async def asyncTearDown(self):
        await self.service.close()
        self.temp.cleanup()

    async def test_dedicated_and_optional_routes_forward_original_bytes_and_geometry(self):
        app = FastAPI()
        def protect(request):
            if request.headers.get('x-book-assistant') != '1':raise HTTPException(403)
        install_formula_ocr(app,self.service,protect)
        data = encoded()
        with patch.object(Image,'open',side_effect=AssertionError('NAS should pass original bytes')), \
                patch.object(Path,'open',side_effect=AssertionError('in-memory requests')):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://nas') as client:
                self.assertTrue((await client.get('/_assist/ocr/spotting/status')).json()['ready'])
                for route, extra in [('/_assist/ocr/spotting',{}),('/_assist/ocr/recognize',{'coordinates':True})]:
                    denied = await client.post(route,json={'image':'data:image/png;base64,'+data,**extra})
                    self.assertEqual(denied.status_code,403)
                    response = await client.post(route,json={'image':'data:image/png;base64,'+data,**extra},
                                                 headers={'X-Book-Assistant':'1'})
                    self.assertEqual(response.status_code,200)
                    self.assertEqual(response.json()['rec_polys'], self.reply['rec_polys'])
                    self.assertEqual(response.headers['cache-control'],'no-store')
        posts = [call for call in self.calls if call.method == 'POST']
        self.assertEqual(len(posts),2)
        for call in posts:
            self.assertEqual(call.url.path,'/recognize/spotting')
            self.assertEqual(json.loads(call.content), {'image':data})

    async def test_bad_or_misaligned_geometry_fails_at_the_proxy(self):
        original = deepcopy(self.reply)
        corruptions = [('rec_polys',[]), ('rec_polys',[[[600,0],[100,0],[100,50],[0,50]]]),
                       ('rec_polys',[[[0,0],[100,0],[100,0],[0,0]]]),
                       ('rec_texts',['different']), ('width',True), ('coordinate_space','unknown'),
                       ('rec_polys',[[[float('inf'),0],[100,0],[100,50],[0,50]]])]
        for field, value in corruptions:
            with self.subTest(field=field, value=value):
                self.reply = {**original,field:value}
                with self.assertRaises(HTTPException) as caught:
                    await self.service.recognize_spotting('data:image/png;base64,'+encoded())
                self.assertEqual(caught.exception.status_code,502)

    async def test_partial_result_preserves_warning_and_busy_shares_proxy_lock(self):
        self.reply.update(complete=False,unparsed_regions=1,warnings=['定位输出有截断'])
        value = await self.service.recognize_spotting('data:image/png;base64,'+encoded())
        self.assertFalse(value['complete'])
        self.assertEqual(value['warnings'],self.reply['warnings'])
        async with self.service.lock:
            with self.assertRaises(HTTPException) as caught:
                await self.service.recognize_spotting('data:image/png;base64,'+encoded())
            self.assertEqual(caught.exception.status_code,429)


class WorkerRoutesTests(unittest.IsolatedAsyncioTestCase):
    async def test_spotting_and_alias_use_one_gpu_inference_in_memory(self):
        data = encoded()
        server.decode_image(data)
        with patch.object(server,'ready',True),patch.object(server,'infer',return_value={'text':'fixture'}) as infer, \
                patch.object(Path,'open',side_effect=AssertionError('in-memory images')):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app),base_url='http://pc') as client:
                for route, extra in [('/recognize/spotting',{}),('/recognize/text',{'coordinates':True})]:
                    response = await client.post(route,json={'image':data,**extra})
                    self.assertEqual(response.status_code,200)
                    self.assertEqual(response.headers['cache-control'],'no-store')
                bad = await client.post('/recognize/text',json={'image':data,'coordinates':'false'})
                self.assertEqual(bad.status_code,422)
        self.assertEqual(infer.call_count,2)
        self.assertTrue(all(call.kwargs == {'task':'spotting'} for call in infer.call_args_list))
        with patch.object(server,'ready',True):
            async with server.busy:
                with self.assertRaises(HTTPException) as caught:
                    await server.recognize_spotting(server.Recognize(image=data))
                self.assertEqual(caught.exception.status_code,429)


if __name__ == '__main__':unittest.main()
