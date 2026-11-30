import asyncio,base64,io,json,tempfile,time,unittest,uuid
from pathlib import Path
from unittest.mock import AsyncMock
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image
from app.store import Store
from app.discussions import Discussions
from app.artifacts import Artifacts,compile_html,install_artifacts
from app.discussion_tools import DiscussionTools
from app.visual_contract import validation_ok
from app.visual_delivery import VisualDelivery

def rendered():
    out=io.BytesIO();im=Image.new('RGB',(32,32),'white');im.putpixel((2,2),(0,0,0));im.save(out,'PNG')
    return {'mime':'image/png','data':base64.b64encode(out.getvalue()).decode(),'validation':{'version':1,'environment':'sandbox-opaque','readiness':'explicit','static_preview':'passed','interaction':'not_tested','warnings':[]}}

class DeliveryTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name);self.store=Store(self.root/'test.db');self.repo=Discussions(self.store)
        self.board=uuid.uuid4().hex;self.post=uuid.uuid4().hex
        self.store.db.execute('INSERT INTO discussions VALUES(?,?,?,?,?,?,?,?,?,?)',(self.board,'reader','sample','index.html','{}',1,0,time.time(),time.time(),None));self.store.db.commit()
        self.repo.add_post(self.post,self.board,'assistant','Answer',[],status='completed')
        self.app=FastAPI();self.media=install_artifacts(self.app,self.repo,self.store,self.root,'reader',lambda r:None)
        self.media.renderer.request=AsyncMock(return_value=rendered());self.tools=DiscussionTools(self.repo,self.media,None,'reader');self.client=TestClient(self.app)
    def tearDown(self):self.client.close();self.store.db.close();self.temp.cleanup()
    def call(self,name,**args):return asyncio.run(self.tools.execute(self.board,self.post,name,args))
    def data(self,r):return json.loads(r['contentItems'][0]['text'])
    def publish(self,**extra):return self.call('publish_visual',**{'title':'Demo','source':'<p>Demo</p><script>BookVisual.ready()</script>',**extra})

    def test_invalid_dimensions_and_oversized_source_are_durable_and_readable(self):
        source='/*'+('x'*60001)+'*/'
        r=self.publish(source=source,width=2000);self.assertFalse(r['success']);id=self.data(r)['attempt_id']
        self.media.renderer.request.assert_not_awaited()
        self.assertEqual(self.media.delivery.read(id,self.board)['args']['source'],source)
        parts=[];offset=0
        while True:
            part=self.data(self.call('read_visual_attempt',attempt_id=id,offset=offset));parts.append(part['source']);offset=part['next_offset']
            if offset is None:break
        self.assertEqual(''.join(parts),source)
        self.assertEqual(self.client.get(f'/_assist/discussions/{self.board}/visual-attempts/{id}?download=true').status_code,200)
        self.assertEqual(self.client.get(f'/_assist/discussions/{"0"*32}/visual-attempts/{id}').status_code,404)
        self.assertFalse(self.media.delivery.audit(self.post,True)['complete'])

    def test_failure_and_fixed_retry_have_real_ids_and_resolve_only_their_failure(self):
        failed=self.data(self.publish(width=2000))['attempt_id'];fixed=self.publish(retry_of=failed)
        self.assertTrue(fixed['success']);artifact=self.data(fixed)['artifact'];self.assertTrue(validation_ok(artifact['validation']))
        self.assertTrue(self.media.delivery.audit(self.post,True)['complete'])
        self.assertEqual(self.media.delivery.read(failed,self.board)['resolved_by'],self.data(fixed)['attempt_id'])
        Path(self.media.get(artifact['id'])['path']).unlink()
        self.assertFalse(self.media.delivery.audit(self.post,True)['complete'])

    def test_renderer_failure_and_legacy_success_without_proof_cannot_publish(self):
        self.media.renderer.request.side_effect=ValueError('CSP blocked external script')
        r=self.publish();self.assertFalse(r['success']);self.assertIn('CSP',self.data(r)['error']);self.assertEqual(self.repo.post(self.post,self.board)['assets'],[])
        self.media.renderer.request.side_effect=None;self.media.renderer.request.return_value={k:v for k,v in rendered().items() if k!='validation'}
        r=self.publish();self.assertFalse(r['success']);self.assertIn('校验报告',self.data(r)['error'])

    def test_blank_image_rejected_and_original_source_is_preserved(self):
        out=io.BytesIO();Image.new('RGB',(50,50),'white').save(out,'PNG');r=rendered();r['data']=base64.b64encode(out.getvalue()).decode();self.media.renderer.request.return_value=r
        result=self.publish();self.assertFalse(result['success']);self.assertIn('单一颜色',self.data(result)['error'])

    def test_jsxgraph_is_saved_but_not_delivered_until_validation_passes(self):
        self.media.renderer.request.side_effect=ValueError('bad graph code')
        result=self.call('append_post',kind='jsxgraph',text='broken()');data=self.data(result)
        self.assertFalse(result['success']);self.assertTrue(data['saved']);id=data['post']['id'];self.assertEqual(self.repo.post(id,self.board)['text'],'broken()')
        self.assertFalse(self.media.delivery.audit(self.post,True)['complete'])
        self.media.renderer.request.side_effect=None
        fixed=self.call('update_post',kind='jsxgraph',post_id=id,revision=1,text="board.create('point',[1,1]);",reason='修复',retry_of=data['attempt_id'])
        self.assertTrue(fixed['success']);self.assertTrue(self.media.delivery.audit(self.post,True)['complete'])
        post=self.repo.post(id,self.board);self.repo.set_post_deleted(id,self.board,post['revision'],True)
        self.assertFalse(self.media.delivery.audit(self.post,True)['complete'])

    def test_browser_error_survives_readback_and_ready_cannot_erase_it(self):
        artifact=self.data(self.publish())['artifact'];body={'kind':'artifact','target':artifact['id'],'session':'a'*32,'state':'error','detail':'late rendering error'}
        self.assertEqual(self.client.post('/_assist/visual-runtime',json=body).status_code,200)
        body['state']='ready';self.client.post('/_assist/visual-runtime',json=body)
        read=self.data(self.call('read_visual',artifact_id=artifact['id']))
        self.assertEqual(read['validation']['browser_runs'][0]['state'],'error')
        self.assertIn('late rendering error',read['validation']['browser_runs'][0]['detail'])

    def test_manual_revision_failure_retains_original_and_failed_source(self):
        artifact=self.data(self.publish())['artifact'];post=self.repo.post(self.post,self.board)
        body={'title':'bad edit','source':'failed source','width':9999,'post_revision':post['revision']}
        response=self.client.post('/_assist/artifacts/'+artifact['id']+'/revise',json=body);self.assertEqual(response.status_code,409)
        attempts=self.media.delivery.summaries(self.post);self.assertEqual(attempts[-1]['status'],'failed')
        self.assertEqual(self.media.delivery.read(attempts[-1]['id'],self.board)['args']['source'],'failed source')
        self.assertEqual(self.repo.post(self.post,self.board)['assets'][0]['id'],artifact['id'])

    def test_new_source_rejects_removed_elements_while_legacy_warns(self):
        for source in ('<base href="/">','<meta http-equiv="refresh" content="0">','<script type="importmap">{}</script>'):
            with self.assertRaises(ValueError):compile_html(source,strict=True)
            self.assertIn('warnings',compile_html(source));self.assertIn('BookVisual',compile_html(source))

    def test_pending_source_survives_restart_as_interrupted_and_validation_follows_source(self):
        id=self.media.delivery.start(self.board,self.post,'publish_visual',{'source':'pending'})
        restored=VisualDelivery(self.store.db);self.assertEqual(restored.read(id,self.board)['status'],'interrupted')
        restored.validated('post',self.post,'old',rendered()['validation'])
        self.assertFalse(validation_ok(restored.validation('post',self.post,'new')))
        foreign=restored.start('f'*32,self.post,'publish_visual',{'source':'private'})
        result=self.publish(retry_of=foreign);self.assertFalse(result['success'])

if __name__=='__main__':unittest.main()
