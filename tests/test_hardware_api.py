import unittest
from unittest.mock import AsyncMock,patch
from fastapi import FastAPI,HTTPException
from fastapi.testclient import TestClient
from app.hardware import install_hardware

class HardwareAPI(unittest.TestCase):
    def setUp(self):
        app=FastAPI()
        def protect(request):
            if request.headers.get('x-book-assistant')!='1':raise HTTPException(403)
        install_hardware(app,protect);self.client=TestClient(app)
        self.mock=AsyncMock(return_value={'id':'a'*32,'state':'running'})
        self.patch=patch('app.hardware.PythonRunner.request',self.mock);self.patch.start()
    def tearDown(self):self.patch.stop();self.client.close()
    def test_start_is_validated_before_forwarding(self):
        r=self.client.post('/_assist/hardware/sessions',json={'kind':'renode','code':'int main(){}'},headers={'X-Book-Assistant':'1'})
        self.assertEqual(r.status_code,200);self.assertEqual(self.mock.call_args.args[1],'/sessions')
        self.assertEqual(self.client.post('/_assist/hardware/sessions',json={'kind':'shell','code':'true'},headers={'X-Book-Assistant':'1'}).status_code,422)
        self.assertEqual(self.mock.call_count,1)
    def test_mutations_require_marker(self):
        r=self.client.post('/_assist/hardware/sessions',json={'kind':'renode','code':'int main(){}'})
        self.assertEqual(r.status_code,403);self.mock.assert_not_called()
    def test_assets_mime_and_traversal(self):
        self.mock.return_value=b'const x=1;'
        r=self.client.get('/_assist/hardware/lab/lab.js');self.assertIn('text/javascript',r.headers['content-type'])
        self.assertEqual(self.client.get('/_assist/hardware/lab/examples.json').status_code,200)
        for path in ['lab/%2e%2e/service.py','lab/a.py','sessions/not-a-key','control/hardware.sock']:
            self.assertEqual(self.client.get('/_assist/hardware/'+path).status_code,404)
    def test_debug_address_and_session_keys(self):
        url='/_assist/hardware/sessions/'+'a'*32+'/command'
        self.assertEqual(self.client.post(url,json={'action':'memory','address':'0x80000000'},headers={'X-Book-Assistant':'1'}).status_code,200)
        self.assertEqual(self.client.post(url,json={'action':'memory','address':'x; shell'},headers={'X-Book-Assistant':'1'}).status_code,422)
        self.assertEqual(self.client.post('/_assist/hardware/sessions/wrong/command',json={'action':'stop'},headers={'X-Book-Assistant':'1'}).status_code,404)

if __name__=='__main__':unittest.main()
