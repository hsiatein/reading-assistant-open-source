import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from app.typst import install_typst


class TypstApiTests(unittest.TestCase):
    def setUp(self):
        self.store=Mock();self.store.image.return_value=None
        app=FastAPI()
        def protect(request):
            if request.headers.get('X-Book-Assistant')!='1':raise HTTPException(403)
        install_typst(app,self.store,'reader',protect)
        self.client=TestClient(app)

    def post(self,body):
        return self.client.post('/_assist/typst/analysis',json=body,headers={'X-Book-Assistant':'1'})

    def test_forwards_unsaved_source_and_codepoint_position(self):
        with patch('app.typst.Renderer.request',new=AsyncMock(return_value={'items':[]})) as request:
            response=self.post({'kind':'complete','code':'😀 #tab','line':1,'column':6})
            self.assertEqual(response.status_code,200)
            request.assert_awaited_once_with('/typst/analysis',{'kind':'complete','code':'😀 #tab','line':1,'column':6,'images':{}})

    def test_uses_owned_uploaded_images_only(self):
        with tempfile.TemporaryDirectory() as folder:
            file=Path(folder)/'image.png';file.write_bytes(b'PNG')
            self.store.image.return_value=str(file)
            with patch('app.typst.Renderer.request',new=AsyncMock(return_value={'diagnostics':[]})) as request:
                self.post({'kind':'diagnostics','code':'#image("/_assist/images/'+'a'*32+'")'})
                self.store.image.assert_called_once_with('a'*32,'reader')
                self.assertEqual(request.await_args.args[1]['images'],{'a'*32:'UE5H'})

    def test_offline_reports_unavailable_without_running_locally(self):
        with patch('app.typst.Renderer.request',new=AsyncMock(side_effect=ValueError('计算电脑离线'))):
            response=self.post({'kind':'hover','code':'#table()'})
            self.assertTrue(response.json()['unavailable'])

    def test_rejects_unprotected_and_invalid_requests(self):
        self.assertEqual(self.client.post('/_assist/typst/analysis',json={'kind':'complete','code':''}).status_code,403)
        for body in ({'kind':'run','code':''},{'kind':'complete','code':'x'*60001},{'kind':'complete','code':'','path':'/etc/passwd'}):
            self.assertEqual(self.post(body).status_code,422)


if __name__=='__main__':unittest.main()
