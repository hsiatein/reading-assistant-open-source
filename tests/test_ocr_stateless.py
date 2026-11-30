import asyncio,base64,io
from pathlib import Path
import unittest
from unittest.mock import patch
import httpx
from PIL import Image
from tests.test_ocr_startup import server

def encoded(mode='RGB',color='white',fmt='PNG'):
    f=io.BytesIO();Image.new(mode,(64,32),color).save(f,fmt)
    return base64.b64encode(f.getvalue()).decode()

class StatelessTests(unittest.IsolatedAsyncioTestCase):
    async def test_every_request_infers_in_memory_without_result_file_reads_or_writes(self):
        data=encoded();result={'latex':'x=2','complete':True,'seconds':.01,'profile':server.PROFILE,'model':server.MODEL}
        # Load Pillow plugins before prohibiting filesystem operations.
        server.decode_image(data)
        with patch.object(server,'ready',True),patch.object(server,'infer',return_value=result) as infer,patch.object(Path,'open',side_effect=AssertionError('OCR must not persist')):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app),base_url='http://ocr') as client:
                for _ in range(2):
                    r=await client.post('/recognize',json={'image':data})
                    self.assertEqual(r.status_code,200);self.assertFalse(r.json()['cached'])
                    self.assertEqual(r.headers['cache-control'],'no-store')
        self.assertEqual(infer.call_count,2)

    async def test_pc_validates_pixels_and_white_background_without_nas_processing(self):
        image=server.decode_image(encoded('RGBA',(0,0,0,0)))
        self.assertEqual(image.getpixel((0,0)),(255,255,255))
        self.assertEqual(server.decode_image(encoded(fmt='JPEG')).size,(64,32))
        for data in [base64.b64encode(b'not an image').decode(),encoded(fmt='GIF')]:
            with self.assertRaises(server.HTTPException) as caught:server.decode_image(data)
            self.assertEqual(caught.exception.status_code,400)

    async def test_busy_request_does_not_decode_or_start_another_inference(self):
        with patch.object(server,'ready',True),patch.object(server,'decode_image',side_effect=AssertionError('must reject early')):
            async with server.busy:
                with self.assertRaises(server.HTTPException) as caught:await server.recognize(server.Recognize(image='abc'))
                self.assertEqual(caught.exception.status_code,429)

    async def test_image_validation_failure_releases_gpu_lock(self):
        with patch.object(server,'ready',True):
            with self.assertRaises(server.HTTPException):await server.recognize(server.Recognize(image='!invalid!'))
            self.assertFalse(server.busy.locked())

if __name__=='__main__':unittest.main()
